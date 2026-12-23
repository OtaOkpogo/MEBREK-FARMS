
const crypto = require("crypto");

const PAYSTACK_BASE_URL = "https://api.paystack.co";
const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;

/**
 * Get and validate the Paystack secret key.
 */
const getPaystackSecretKey = () => {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;

  if (!secretKey) {
    throw new Error("PAYSTACK_SECRET_KEY is not configured.");
  }

  return secretKey;
};

/**
 * Make an authenticated request to Paystack.
 */
const paystackRequest = async (endpoint, options = {}) => {
  const secretKey = getPaystackSecretKey();

  const response = await fetch(`${PAYSTACK_BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("Paystack returned an invalid response.");
  }

  if (!response.ok || result.status !== true) {
    throw new Error(
      result.message || "Unable to complete the Paystack request.",
    );
  }

  return result.data;
};

/**
 * Initialize a Paystack transaction.
 *
 * Amount must be supplied in kobo.
 */
const initializeTransaction = async ({
  email,
  amount,
  reference,
  callback_url,
  metadata,
}) => {
  if (!email || typeof email !== "string") {
    throw new Error("A valid customer email is required.");
  }

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Payment amount must be a positive integer in kobo.");
  }

  if (!reference || typeof reference !== "string") {
    throw new Error("A valid payment reference is required.");
  }

  const payload = {
    email: email.trim().toLowerCase(),
    amount,
    currency: "NGN",
    reference,
  };

  if (callback_url) {
    payload.callback_url = callback_url;
  }

  if (metadata) {
    payload.metadata = metadata;
  }

  const data = await paystackRequest("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify(payload),
  });

  if (
    !data ||
    !data.authorization_url ||
    !data.access_code ||
    !data.reference
  ) {
    throw new Error("Paystack did not return the required checkout details.");
  }

  return {
    authorizationUrl: data.authorization_url,
    accessCode: data.access_code,
    reference: data.reference,
  };
};

/**
 * Verify a transaction directly with Paystack.
 */
const verifyTransaction = async (reference) => {
  if (!reference || typeof reference !== "string") {
    throw new Error("A valid transaction reference is required.");
  }

  const data = await paystackRequest(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    {
      method: "GET",
    },
  );

  return data;
};

/**
 * Compare two hexadecimal SHA-512 signatures safely.
 */
const timingSafeSignatureMatch = (expected, received) => {
  if (
    typeof received !== "string" ||
    !/^[a-f0-9]{128}$/i.test(received)
  ) {
    return false;
  }

  const expectedBuffer = Buffer.isBuffer(expected)
    ? expected
    : Buffer.from(expected, "hex");

  const receivedBuffer = Buffer.from(received, "hex");

  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
};

/**
 * Validate the current Paystack-Signature format.
 *
 * Format:
 * t=timestamp,v1=keyId:signature
 *
 * Paystack can include multiple v1 signatures during secret rotation.
 */
const verifyModernWebhookSignature = (rawBody, signatureHeader) => {
  const webhookSecret = process.env.PAYSTACK_WEBHOOK_SECRET;

  if (!webhookSecret || !Buffer.isBuffer(rawBody)) {
    return false;
  }

  if (typeof signatureHeader !== "string") {
    return false;
  }

  const parts = signatureHeader.split(",");
  let timestamp = null;
  const signatures = [];

  for (const part of parts) {
    const separatorIndex = part.indexOf("=");

    if (separatorIndex === -1) {
      continue;
    }

    const key = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();

    if (key === "t") {
      if (timestamp !== null || !/^\d+$/.test(value)) {
        return false;
      }

      timestamp = Number(value);
    }

    if (key === "v1") {
      const signatureSeparator = value.indexOf(":");

      if (signatureSeparator === -1) {
        continue;
      }

      const keyId = value.slice(0, signatureSeparator).trim();
      const signature = value.slice(signatureSeparator + 1).trim();

      if (keyId && /^[a-f0-9]{128}$/i.test(signature)) {
        signatures.push(signature);
      }
    }
  }

  if (
    !Number.isSafeInteger(timestamp) ||
    signatures.length === 0
  ) {
    return false;
  }

  const currentTimestamp = Math.floor(Date.now() / 1000);

  if (
    Math.abs(currentTimestamp - timestamp) >
    WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac("sha512", webhookSecret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();

  return signatures.some((signature) =>
    timingSafeSignatureMatch(expectedSignature, signature),
  );
};

/**
 * Validate the legacy X-Paystack-Signature format.
 *
 * This is supported as a fallback while Paystack is transitioning
 * integrations to the newer webhook signing secret.
 */
const verifyLegacyWebhookSignature = (rawBody, signatureHeader) => {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;

  if (!secretKey || !Buffer.isBuffer(rawBody)) {
    return false;
  }

  if (
    typeof signatureHeader !== "string" ||
    !/^[a-f0-9]{128}$/i.test(signatureHeader)
  ) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac("sha512", secretKey)
    .update(rawBody)
    .digest();

  return timingSafeSignatureMatch(expectedSignature, signatureHeader);
};

/**
 * Verify an incoming Paystack webhook.
 *
 * Prefer the modern signature when supplied.
 * Use the legacy signature only when the modern header is absent.
 */
const verifyWebhookSignature = (req) => {
  const rawBody = req.rawBody;

  if (!Buffer.isBuffer(rawBody)) {
    return false;
  }

  const modernSignature = req.headers["paystack-signature"];

  if (modernSignature) {
    return verifyModernWebhookSignature(rawBody, modernSignature);
  }

  const legacySignature = req.headers["x-paystack-signature"];

  return verifyLegacyWebhookSignature(rawBody, legacySignature);
};

module.exports = {
  initializeTransaction,
  verifyTransaction,
  verifyWebhookSignature,
};

