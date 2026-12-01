const mongoose = require("mongoose");

const EggSale = require("../models/EggSale");
const CustomerCreditLedger = require("../models/CustomerCreditLedger");
const CustomerCreditAccount = require("../models/CustomerCreditAccount");
const Customer = require("../models/Customer");
const SaleAccessRequest = require("../models/SaleAccessRequest");

const {
  addCustomerCredit,
  applyCustomerCredit,
  adjustCustomerCredit,
  reverseCustomerCredit,
  restoreCustomerCredit,
  roundMoney,
} = require("../utils/customerCredit");

const { EGG_CATEGORY_PRICES } = require("../models/EggSale");
const { logAudit } = require("../utils/auditLogger");

const ACCESS_WINDOW_MS = 24 * 60 * 60 * 1000;
const EGGS_PER_CRATE = 30;
const VALID_PAYMENT_METHODS = ["Cash", "Transfer", "POS"];

const getRequesterId = (req) => req.user?.id || req.user?._id || null;

const isSuperadmin = (req) => req.user?.role === "superadmin";
const isManager = (req) => req.user?.role === "manager";

// Managers and superadmins can correct existing sales.
const canEditSales = (req) => isSuperadmin(req) || isManager(req);

const isWithinRecentWindow = (sale) =>
  !!sale?.createdAt &&
  new Date(sale.createdAt).getTime() >= Date.now() - ACCESS_WINDOW_MS;

async function hasTemporarySaleAccess(req, saleType, sale) {
  if (isSuperadmin(req)) return true;

  const requesterId = getRequesterId(req);

  if (!requesterId || !sale || sale.isDeleted || sale.isVoided) {
    return false;
  }

  if (isWithinRecentWindow(sale)) return true;

  return !!(await SaleAccessRequest.exists({
    saleType,
    saleId: sale._id,
    requesterId,
    status: "approved",
    accessExpiresAt: { $gt: new Date() },
  }));
}

async function getGrantedSaleIds(req, saleType) {
  if (isSuperadmin(req)) return null;

  const requesterId = getRequesterId(req);

  if (!requesterId) return [];

  const rows = await SaleAccessRequest.find({
    saleType,
    requesterId,
    status: "approved",
    accessExpiresAt: { $gt: new Date() },
  })
    .select("saleId")
    .lean();

  return rows.map((row) => row.saleId);
}

// =====================================================
// AUDIT SNAPSHOT
// =====================================================

const getEggSaleAuditSnapshot = (sale) => {
  if (!sale) return null;

  return {
    invoiceNumber: sale.invoiceNumber,
    customerId: sale.customerId,
    customer: sale.customer,
    phone: sale.phone,
    date: sale.date,
    lineItems: sale.lineItems,
    cratesSold: sale.cratesSold,
    halfCratesSold: sale.halfCratesSold,
    looseEggs: sale.looseEggs,
    discount: sale.discount,
    transportCharge: sale.transportCharge,
    totalAmount: sale.totalAmount,
    payments: sale.payments,
    amountPaid: sale.amountPaid,
    creditApplied: sale.creditApplied || 0,
    balance: sale.balance,
    paymentMethod: sale.paymentMethod,
    status: sale.status,
    remarks: sale.remarks,
    isDeleted: sale.isDeleted,
    deletedAt: sale.deletedAt,
    isVoided: sale.isVoided || false,
    voidedAt: sale.voidedAt || null,
    voidedBy: sale.voidedBy || null,
    voidReason: sale.voidReason || "",
  };
};

// =====================================================
// VALIDATION HELPERS
// =====================================================

const buildValidatedLineItems = (lineItems) => {
  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    throw new Error("At least one egg category is required.");
  }

  const seenCategories = new Set();

  return lineItems.map((item) => {
    const category = String(item?.category || "")
      .trim()
      .toLowerCase();

    if (!Object.prototype.hasOwnProperty.call(EGG_CATEGORY_PRICES, category)) {
      throw new Error(`Unknown egg category: ${category}`);
    }

    if (seenCategories.has(category)) {
      throw new Error(
        `The ${category} egg category has been entered more than once.`,
      );
    }

    seenCategories.add(category);

    const cratesSold = Number(item?.cratesSold || 0);
    const halfCratesSold = Number(item?.halfCratesSold || 0);
    const looseEggs = Number(item?.looseEggs || 0);

    if (
      !Number.isFinite(cratesSold) ||
      !Number.isFinite(halfCratesSold) ||
      !Number.isFinite(looseEggs)
    ) {
      throw new Error("Egg quantities must be valid numbers.");
    }

    if (cratesSold < 0 || halfCratesSold < 0 || looseEggs < 0) {
      throw new Error("Egg quantities cannot be negative.");
    }

    const cratePrice = Number(EGG_CATEGORY_PRICES[category]);
    const halfCratePrice = cratePrice / 2;
    const eggPrice = Math.round(cratePrice / EGGS_PER_CRATE);

    const subtotal =
      cratesSold * cratePrice +
      halfCratesSold * halfCratePrice +
      looseEggs * eggPrice;

    return {
      category,
      cratesSold,
      halfCratesSold,
      looseEggs,
      cratePrice,
      eggPrice,
      subtotal: roundMoney(subtotal),
    };
  });
};

const getLegacySaleTotal = (sale) => {
  const cratePrice = Number(sale.cratePrice || 0);

  return (
    Number(sale.cratesSold || 0) * cratePrice +
    Number(sale.halfCratesSold || 0) * (cratePrice / 2) +
    Number(sale.looseEggs || 0) * Number(sale.eggPrice || 0)
  );
};

const calculateTotal = (lineItems, transportCharge = 0, discount = 0) => {
  const itemsTotal = lineItems.reduce(
    (sum, item) => sum + Number(item.subtotal || 0),
    0,
  );

  const transport = Number(transportCharge || 0);
  const discountAmount = Number(discount || 0);

  if (!Number.isFinite(transport) || transport < 0) {
    throw new Error("Invalid transport charge.");
  }

  if (!Number.isFinite(discountAmount) || discountAmount < 0) {
    throw new Error("Invalid discount amount.");
  }

  return roundMoney(Math.max(0, itemsTotal + transport - discountAmount));
};

// =====================================================
// PAYMENT HELPERS
// =====================================================

const normalizePayments = (payments) => {
  if (!Array.isArray(payments)) return [];

  return payments
    .map((payment) => {
      if (!payment) return null;

      const method = String(payment.method || "").trim();
      const amount = Number(payment.amount || 0);

      if (!method && amount <= 0) return null;

      if (!VALID_PAYMENT_METHODS.includes(method)) {
        throw new Error(
          "Invalid payment method. Allowed methods are Cash, Transfer and POS.",
        );
      }

      if (!Number.isFinite(amount) || amount < 0) {
        throw new Error("Payment amounts must be valid non-negative numbers.");
      }

      if (amount === 0) return null;

      let paidAt = new Date();

      if (payment.paidAt) {
        const suppliedDate = new Date(payment.paidAt);

        if (!Number.isNaN(suppliedDate.getTime())) {
          paidAt = suppliedDate;
        }
      }

      return { method, amount: roundMoney(amount), paidAt };
    })
    .filter(Boolean);
};

const calculatePayment = (totalAmount, payments = [], creditApplied = 0) => {
  const normalizedPayments = Array.isArray(payments) ? payments : [];

  const paid = roundMoney(
    normalizedPayments.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0,
    ),
  );

  const appliedCredit = roundMoney(creditApplied || 0);

  if (!Number.isFinite(paid) || paid < 0) {
    throw new Error("Invalid payment total.");
  }

  if (!Number.isFinite(appliedCredit) || appliedCredit < 0) {
    throw new Error("Invalid applied customer credit.");
  }

  if (appliedCredit > totalAmount) {
    throw new Error("Applied customer credit cannot exceed the sale total.");
  }

  const balance = Math.max(0, roundMoney(totalAmount - paid - appliedCredit));

  const settled = paid + appliedCredit;

  let status = "Unpaid";

  if (totalAmount > 0 && settled >= totalAmount) {
    status = "Paid";
  } else if (settled > 0) {
    status = "Part Paid";
  }

  const methods = [
    ...new Set(normalizedPayments.map((payment) => payment.method)),
  ];

  let paymentMethod = "Cash";

  if (methods.length === 1) {
    paymentMethod = methods[0];
  } else if (methods.length > 1) {
    paymentMethod = "Mixed";
  }

  return {
    amountPaid: paid,
    creditApplied: appliedCredit,
    balance,
    status,
    paymentMethod,
  };
};

const resolvePayments = ({ payments, amountPaid, paymentMethod }) => {
  if (Array.isArray(payments)) {
    return normalizePayments(payments);
  }

  const legacyAmount = Number(amountPaid || 0);

  if (!Number.isFinite(legacyAmount) || legacyAmount < 0) {
    throw new Error("Invalid amount paid.");
  }

  if (legacyAmount === 0) return [];

  const legacyMethod = String(paymentMethod || "Cash").trim();

  if (!VALID_PAYMENT_METHODS.includes(legacyMethod)) {
    throw new Error(
      "Invalid payment method. Allowed methods are Cash, Transfer and POS.",
    );
  }

  return [
    {
      method: legacyMethod,
      amount: roundMoney(legacyAmount),
      paidAt: new Date(),
    },
  ];
};

const samePaymentSegments = (incoming, existing) => {
  const left = normalizePayments(incoming).map((item) => ({
    method: item.method,
    amount: roundMoney(item.amount),
  }));

  const right = normalizePayments(existing || []).map((item) => ({
    method: item.method,
    amount: roundMoney(item.amount),
  }));

  return JSON.stringify(left) === JSON.stringify(right);
};

const sameLineItemValues = (incoming, existing) => {
  if (!Array.isArray(incoming)) return true;

  try {
    const left = buildValidatedLineItems(incoming).map((item) => ({
      category: item.category,
      cratesSold: item.cratesSold,
      halfCratesSold: item.halfCratesSold,
      looseEggs: item.looseEggs,
      subtotal: item.subtotal,
    }));

    const right = (existing || []).map((item) => ({
      category: item.category,
      cratesSold: Number(item.cratesSold || 0),
      halfCratesSold: Number(item.halfCratesSold || 0),
      looseEggs: Number(item.looseEggs || 0),
      subtotal: Number(item.subtotal || 0),
    }));

    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
};

// =====================================================
// INVOICE NUMBER
// =====================================================

const generateInvoiceNumber = async (year) => {
  const prefix = `INV-${year}-`;

  const lastSale = await EggSale.findOne({
    invoiceNumber: {
      $regex: `^${prefix}`,
    },
  })
    .sort({ invoiceNumber: -1 })
    .select("invoiceNumber");

  let nextSequence = 1;

  if (lastSale?.invoiceNumber) {
    const lastSequence = parseInt(
      lastSale.invoiceNumber.replace(prefix, ""),
      10,
    );

    if (!Number.isNaN(lastSequence)) {
      nextSequence = lastSequence + 1;
    }
  }

  return `${prefix}${String(nextSequence).padStart(5, "0")}`;
};

// =====================================================
// CUSTOMER RESOLUTION
// =====================================================

const resolveCustomer = async ({ customerId, customer, phone, session }) => {
  if (!customerId) {
    const customerName = String(customer || "").trim();

    if (!customerName) {
      throw new Error("Customer name is required.");
    }

    return {
      customerId: null,
      customer: customerName,
      phone: String(phone || "").trim(),
    };
  }

  let query = Customer.findOne({
    _id: customerId,
    isDeleted: false,
    isActive: true,
  });

  if (session) query = query.session(session);

  let customerRecord;

  try {
    customerRecord = await query;
  } catch (err) {
    if (err.name === "CastError") {
      throw new Error("Invalid customer selected.");
    }

    throw err;
  }

  if (!customerRecord) {
    throw new Error("Selected customer was not found or is inactive.");
  }

  return {
    customerId: customerRecord._id,
    customer: customerRecord.name,
    phone: customerRecord.phone || "",
  };
};

// =====================================================
// FINANCIAL HISTORY HELPERS
// =====================================================

const hasSaleFinancialHistory = async (sale, session) => {
  if (Number(sale.amountPaid || 0) > 0 || Number(sale.creditApplied || 0) > 0) {
    return true;
  }

  let query = CustomerCreditLedger.exists({
    saleId: sale._id,
  });

  if (session) query = query.session(session);

  return !!(await query);
};

/*
 * Customer credit created from an invoice's overpayment is recorded
 * as credit_created.
 *
 * When the invoice total is corrected, adjustment entries with the
 * description "Invoice overpayment correction" increase or decrease
 * that same overpayment credit.
 *
 * We calculate the net amount issued from those entries. This allows
 * subsequent corrections and voiding to work without deleting ledger
 * history.
 */
const getNetInvoiceOverpaymentCredit = async (sale, session) => {
  let query = CustomerCreditLedger.find({
    saleId: sale._id,
    $or: [
      { entryType: "credit_created" },
      {
        entryType: "adjustment",
        description: /^Invoice overpayment correction/,
      },
    ],
  })
    .select("entryType direction amount")
    .lean();
  if (session) query = query.session(session);

  const entries = await query;

  let netCredit = 0;

  for (const entry of entries) {
    const amount = Number(entry.amount || 0);

    if (entry.entryType === "credit_created") {
      netCredit += amount;
    } else if (entry.direction === "credit") {
      netCredit += amount;
    } else if (entry.direction === "debit") {
      netCredit -= amount;
    }
  }

  return roundMoney(Math.max(0, netCredit));
};

/*
 * Reconcile the invoice-generated overpayment credit after an
 * authorized manager or superadmin changes the invoice total.
 *
 * Cash payment segments remain unchanged unless explicitly corrected
 * by a manager or superadmin.
 */
const reconcileInvoiceOverpayment = async ({
  sale,
  desiredOverpayment,
  user,
  session,
  operationKey,
  reason,
}) => {
  const desired = roundMoney(Math.max(0, desiredOverpayment));

  const existing = await getNetInvoiceOverpaymentCredit(sale, session);

  const difference = roundMoney(desired - existing);

  if (Math.abs(difference) < 0.01) {
    return {
      previousCredit: existing,
      newCredit: desired,
      adjustment: 0,
    };
  }

  if (!sale.customerId) {
    throw new Error(
      "This correction requires a registered customer because the invoice has overpayment credit history.",
    );
  }

  if (difference > 0) {
    await adjustCustomerCredit({
      customerId: sale.customerId,
      amount: difference,
      direction: "credit",
      entryType: "adjustment",
      sale,
      user,
      session,
      referenceKey: `${operationKey}:overpayment-credit`,
      description: `Invoice overpayment correction for ${sale.invoiceNumber}.`,
      reason,
    });
  } else {
    await reverseCustomerCredit({
      customerId: sale.customerId,
      amount: Math.abs(difference),
      sale,
      user,
      session,
      referenceKey: `${operationKey}:overpayment-reversal`,
      description: `Invoice overpayment correction reversal for ${sale.invoiceNumber}.`,
      reason,
    });
  }

  return {
    previousCredit: existing,
    newCredit: desired,
    adjustment: difference,
  };
};

// =====================================================
// OUTSTANDING CUSTOMER SUMMARY
// =====================================================

exports.getOutstandingCustomers = async (req, res) => {
  try {
    const role = req.user?.role;

    if (!["superadmin", "manager"].includes(role)) {
      return res.status(403).json({
        message: "You are not authorized to view outstanding egg balances.",
      });
    }

    const sales = await EggSale.find({
      isDeleted: false,
      isVoided: { $ne: true },
    })
      .select(
        "customerId customer phone date createdAt totalAmount amountPaid creditApplied balance",
      )
      .populate("customerId", "name phone")
      .sort({ date: -1, createdAt: -1 })
      .lean();

    const grouped = new Map();

    for (const sale of sales) {
      const total = Number(sale.totalAmount || 0);
      const paid = Number(sale.amountPaid || 0);

      const balance = Math.max(
        0,
        total - paid - Number(sale.creditApplied || 0),
      );

      if (balance <= 0) continue;

      const customer =
        sale.customerId && typeof sale.customerId === "object"
          ? sale.customerId
          : null;

      const name = String(
        sale.customer || customer?.name || "Unknown customer",
      ).trim();

      const phone = String(sale.phone || customer?.phone || "").trim();

      const customerId = customer?._id
        ? String(customer._id)
        : sale.customerId
          ? String(sale.customerId)
          : "";

      const normalizedPhone = phone.replace(/\D/g, "");

      const key = customerId
        ? `id:${customerId}`
        : normalizedPhone
          ? `phone:${normalizedPhone}`
          : `name:${name.toLowerCase()}`;

      const existing = grouped.get(key) || {
        key,
        customerId: customerId || null,
        name,
        phone,
        outstanding: 0,
        invoiceCount: 0,
        lastSale: sale.date || sale.createdAt || null,
      };

      existing.outstanding += balance;
      existing.invoiceCount += 1;

      if (!existing.phone && phone) existing.phone = phone;

      if ((!existing.name || existing.name === "Unknown customer") && name) {
        existing.name = name;
      }

      const currentDate = new Date(sale.date || sale.createdAt || 0).getTime();

      const previousDate = new Date(existing.lastSale || 0).getTime();

      if (currentDate > previousDate) {
        existing.lastSale = sale.date || sale.createdAt;
      }

      grouped.set(key, existing);
    }

    const customers = Array.from(grouped.values()).sort(
      (a, b) => b.outstanding - a.outstanding,
    );

    return res.json({
      customers,
      totalCustomers: customers.length,
      totalOutstanding: customers.reduce(
        (sum, customer) => sum + customer.outstanding,
        0,
      ),
    });
  } catch (err) {
    console.error("GET OUTSTANDING EGG CUSTOMERS ERROR:", err);

    return res.status(500).json({
      message: err.message || "Unable to load outstanding balances.",
    });
  }
};

// =====================================================
// PERIOD SALES SUMMARY
// =====================================================

const EGG_CATEGORY_LABELS = {
  big: "Big",
  jumbo: "Jumbo",
  turkey: "Turkey Egg",
  normal: "Normal",
  small: "Small",
};

exports.getSalesSummary = async (req, res) => {
  try {
    if (!isSuperadmin(req)) {
      return res.status(403).json({
        message: "Only superadmin can view egg sales summaries.",
      });
    }

    const period = String(req.query.period || "daily").toLowerCase();

    const dateInput = String(req.query.date || "");
    const dateMatch = dateInput.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (!["daily", "weekly", "monthly", "yearly"].includes(period)) {
      return res.status(400).json({
        message: "Invalid reporting period.",
      });
    }

    if (!dateMatch) {
      return res.status(400).json({
        message: "A valid reporting date in YYYY-MM-DD format is required.",
      });
    }

    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);

    const selectedDate = new Date(Date.UTC(year, month - 1, day));

    if (
      selectedDate.getUTCFullYear() !== year ||
      selectedDate.getUTCMonth() !== month - 1 ||
      selectedDate.getUTCDate() !== day
    ) {
      return res.status(400).json({
        message: "Invalid reporting date.",
      });
    }

    let start = new Date(Date.UTC(year, month - 1, day));
    let endExclusive = new Date(start);

    if (period === "daily") {
      endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    } else if (period === "weekly") {
      const sundayOffset = start.getUTCDay();

      start.setUTCDate(start.getUTCDate() - sundayOffset);
      endExclusive = new Date(start);
      endExclusive.setUTCDate(endExclusive.getUTCDate() + 7);
    } else if (period === "monthly") {
      start = new Date(Date.UTC(year, month - 1, 1));
      endExclusive = new Date(Date.UTC(year, month, 1));
    } else {
      start = new Date(Date.UTC(year, 0, 1));
      endExclusive = new Date(Date.UTC(year + 1, 0, 1));
    }

    const startKey = start.toISOString().slice(0, 10);

    const endKey = new Date(endExclusive.getTime() - 1)
      .toISOString()
      .slice(0, 10);

    const sales = await EggSale.find({
      isDeleted: false,
      isVoided: { $ne: true },
      date: { $gte: start, $lt: endExclusive },
    })
      .select(
        "date totalAmount amountPaid creditApplied balance lineItems cratesSold halfCratesSold looseEggs cratePrice eggPrice",
      )
      .lean();

    const summary = {
      revenue: 0,
      received: 0,
      outstanding: 0,
      creditApplied: 0,
      customerCreditCreated: 0,
      customerCreditApplied: 0,
      customerCreditRefunded: 0,
      customerCreditAdjustedIn: 0,
      customerCreditAdjustedOut: 0,
      transactions: 0,
    };

    const creditEntries = await CustomerCreditLedger.find({
      createdAt: { $gte: start, $lt: endExclusive },
    })
      .select("entryType direction amount")
      .lean();

    for (const entry of creditEntries) {
      const amount = Number(entry.amount || 0);

      if (entry.entryType === "credit_created") {
        summary.customerCreditCreated += amount;
      }

      if (entry.entryType === "credit_applied") {
        summary.customerCreditApplied += amount;
      }

      if (entry.entryType === "refund") {
        summary.customerCreditRefunded += amount;
      }

      if (entry.entryType === "adjustment" && entry.direction === "credit") {
        summary.customerCreditAdjustedIn += amount;
      }

      if (entry.entryType === "adjustment" && entry.direction === "debit") {
        summary.customerCreditAdjustedOut += amount;
      }
    }

    const categories = Object.fromEntries(
      Object.entries(EGG_CATEGORY_LABELS).map(([key, label]) => [
        key,
        {
          category: key,
          label,
          crates: 0,
          revenue: 0,
        },
      ]),
    );

    categories.other = {
      category: "other",
      label: "Other / legacy",
      crates: 0,
      revenue: 0,
    };

    const buckets = new Map();

    for (const sale of sales) {
      const saleDate = sale.date ? new Date(sale.date) : null;

      if (!saleDate || Number.isNaN(saleDate.getTime())) continue;

      const saleDay = saleDate.toISOString().slice(0, 10);

      summary.revenue += Number(sale.totalAmount || 0);
      summary.received += Number(sale.amountPaid || 0);
      summary.creditApplied += Number(sale.creditApplied || 0);

      summary.outstanding += Number(
        sale.balance ??
          Math.max(
            0,
            Number(sale.totalAmount || 0) -
              Number(sale.amountPaid || 0) -
              Number(sale.creditApplied || 0),
          ),
      );

      summary.transactions += 1;

      const bucketKey = period === "yearly" ? saleDay.slice(0, 7) : saleDay;

      if (!buckets.has(bucketKey)) {
        const bucketDate = new Date(
          `${bucketKey}${period === "yearly" ? "-01" : ""}T12:00:00.000Z`,
        );

        buckets.set(bucketKey, {
          key: bucketKey,
          label:
            period === "yearly"
              ? bucketDate.toLocaleDateString("en-NG", {
                  month: "short",
                  timeZone: "UTC",
                })
              : bucketDate.toLocaleDateString("en-NG", {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                }),
          revenue: 0,
          received: 0,
        });
      }

      const bucket = buckets.get(bucketKey);

      bucket.revenue += Number(sale.totalAmount || 0);
      bucket.received += Number(sale.amountPaid || 0);

      const lineItems =
        Array.isArray(sale.lineItems) && sale.lineItems.length
          ? sale.lineItems
          : (() => {
              const legacyPrice = Number(sale.cratePrice || 0);

              const matchedCategory = Object.keys(EGG_CATEGORY_PRICES).find(
                (key) => Number(EGG_CATEGORY_PRICES[key]) === legacyPrice,
              );

              return [
                {
                  category: matchedCategory || "other",
                  cratesSold: sale.cratesSold || 0,
                  halfCratesSold: sale.halfCratesSold || 0,
                  looseEggs: sale.looseEggs || 0,
                  subtotal:
                    Number(sale.cratesSold || 0) * legacyPrice +
                    (Number(sale.halfCratesSold || 0) * legacyPrice) / 2 +
                    Number(sale.looseEggs || 0) * Number(sale.eggPrice || 0),
                },
              ];
            })();

      for (const item of lineItems) {
        const categoryKey = Object.prototype.hasOwnProperty.call(
          categories,
          item.category,
        )
          ? item.category
          : "other";

        const category = categories[categoryKey];

        const crates =
          Number(item.cratesSold || 0) + Number(item.halfCratesSold || 0) / 2;

        category.crates += crates;
        category.revenue += Number(item.subtotal || 0);
      }
    }

    const chart = Array.from(buckets.values()).sort((a, b) =>
      a.key.localeCompare(b.key),
    );

    return res.json({
      period,
      startDate: startKey,
      endDate: endKey,
      summary,
      categories: Object.values(categories),
      chart,
      reportingScope: "all_non_deleted_non_voided_sales_aggregate",
      invoiceAccessNote:
        "This response contains aggregate figures only. Older invoice details remain subject to existing access restrictions.",
    });
  } catch (err) {
    console.error("GET EGG SALES SUMMARY ERROR:", err);

    return res.status(500).json({
      message: err.message || "Unable to load egg sales summary.",
    });
  }
};

// =====================================================
// GET ALL SALES
// =====================================================

exports.getSales = async (req, res) => {
  try {
    const role = req.user?.role;
    let filter = {};

    if (role === "superadmin") {
      // Superadmin can inspect active, deleted and voided records.
      filter = {};
    } else if (role === "manager") {
      const cutoff = new Date(Date.now() - ACCESS_WINDOW_MS);
      const grantedIds = await getGrantedSaleIds(req, "egg");

      filter = {
        isDeleted: false,
        isVoided: { $ne: true },
        $or: [{ createdAt: { $gte: cutoff } }, { _id: { $in: grantedIds } }],
      };
    } else {
      return res.status(403).json({
        message: "You are not authorized to view egg sales.",
      });
    }

    const sales = await EggSale.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .populate("customerId", "name phone email address customerType isActive")
      .populate("deletedBy", "role name")
      .populate("voidedBy", "role name")
      .populate("soldBy", "role name");

    return res.json(sales);
  } catch (err) {
    console.error("GET SALES ERROR:", err);

    return res.status(500).json({
      message: err.message || "Unable to load egg sales.",
    });
  }
};

// =====================================================
// GET SINGLE SALE
// =====================================================

exports.getSale = async (req, res) => {
  try {
    const sale = await EggSale.findById(req.params.id)
      .populate("customerId", "name phone email address customerType isActive")
      .populate("deletedBy", "role name")
      .populate("voidedBy", "role name")
      .populate("soldBy", "role name");

    if (!sale || (!isSuperadmin(req) && (sale.isDeleted || sale.isVoided))) {
      return res.status(404).json({
        message: "Sale not found.",
      });
    }

    if (!(await hasTemporarySaleAccess(req, "egg", sale))) {
      return res.status(403).json({
        message:
          "This sale is older than 24 hours. Request temporary access from a superadmin.",
      });
    }

    return res.json(sale);
  } catch (err) {
    console.error("GET SINGLE SALE ERROR:", err);

    return res.status(500).json({
      message: err.message,
    });
  }
};

// =====================================================
// CREATE SALE
// =====================================================

exports.createSale = async (req, res) => {
  try {
    const {
      customerId,
      customer,
      phone,
      date,
      lineItems,
      discount,
      transportCharge,
      amountPaid,
      paymentMethod,
      payments,
      creditToApply = 0,
      remarks,
    } = req.body;

    const resolvedCustomer = await resolveCustomer({
      customerId,
      customer,
      phone,
    });

    const saleDate = date ? new Date(`${date}T12:00:00`) : new Date();

    if (Number.isNaN(saleDate.getTime())) {
      return res.status(400).json({
        message: "Invalid sale date.",
      });
    }

    const validatedLineItems = buildValidatedLineItems(lineItems);

    const totalAmount = calculateTotal(
      validatedLineItems,
      transportCharge,
      discount,
    );

    const resolvedPayments = resolvePayments({
      payments,
      amountPaid,
      paymentMethod,
    });

    const cashReceived = roundMoney(
      resolvedPayments.reduce(
        (sum, payment) => sum + Number(payment.amount || 0),
        0,
      ),
    );

    const requestedCredit = roundMoney(creditToApply || 0);

    if (!Number.isFinite(requestedCredit) || requestedCredit < 0) {
      return res.status(400).json({
        message: "Invalid customer credit amount.",
      });
    }

    const maximumCredit = Math.max(0, roundMoney(totalAmount - cashReceived));

    if (requestedCredit > maximumCredit) {
      return res.status(400).json({
        message:
          "Applied credit cannot exceed the invoice balance after cash payments.",
      });
    }

    const overpayment = Math.max(
      0,
      roundMoney(cashReceived + requestedCredit - totalAmount),
    );

    if (
      (requestedCredit > 0 || overpayment > 0) &&
      !resolvedCustomer.customerId
    ) {
      return res.status(400).json({
        message:
          "Select a registered customer to apply credit or record an overpayment.",
      });
    }

    const paymentSummary = calculatePayment(
      totalAmount,
      resolvedPayments,
      requestedCredit,
    );

    const year = saleDate.getFullYear();

    let sale = null;
    let attempts = 0;
    const maxAttempts = 5;

    while (!sale && attempts < maxAttempts) {
      attempts += 1;

      const invoiceNumber = await generateInvoiceNumber(year);
      const session = await mongoose.startSession();

      try {
        await session.withTransaction(async () => {
          const created = await EggSale.create(
            [
              {
                invoiceNumber,
                customerId: resolvedCustomer.customerId,
                customer: resolvedCustomer.customer,
                phone: resolvedCustomer.phone,
                date: saleDate,
                lineItems: validatedLineItems,
                discount: Math.max(0, Number(discount || 0)),
                transportCharge: Math.max(0, Number(transportCharge || 0)),
                totalAmount,
                payments: resolvedPayments,
                amountPaid: paymentSummary.amountPaid,
                creditApplied: requestedCredit,
                balance: paymentSummary.balance,
                paymentMethod: paymentSummary.paymentMethod,
                status: paymentSummary.status,
                remarks: String(remarks || "").trim(),
                soldBy: getRequesterId(req),
              },
            ],
            { session },
          );

          sale = created[0];

          if (requestedCredit > 0) {
            await applyCustomerCredit({
              customerId: resolvedCustomer.customerId,
              amount: requestedCredit,
              sale,
              user: req.user,
              session,
              referenceKey: `egg-sale:${sale._id}:credit-applied`,
            });
          }

          if (overpayment > 0) {
            await addCustomerCredit({
              customerId: resolvedCustomer.customerId,
              amount: overpayment,
              sale,
              user: req.user,
              session,
              referenceKey: `egg-sale:${sale._id}:overpayment`,
              description: `Overpayment received on invoice ${sale.invoiceNumber}.`,
            });
          }
        });
      } catch (error) {
        sale = null;

        if (error.code === 11000 && attempts < maxAttempts) {
          continue;
        }

        throw error;
      } finally {
        await session.endSession();
      }
    }

    if (!sale) {
      throw new Error("Unable to generate a unique invoice number.");
    }

    await sale.populate(
      "customerId",
      "name phone email address customerType isActive",
    );

    await sale.populate("soldBy", "role name");

    await logAudit(req, {
      action: "CREATE",
      module: "Egg Sales",
      description: `Created egg sale invoice ${sale.invoiceNumber} for ${sale.customer}`,
      entityId: sale._id,
      entityName: sale.invoiceNumber,
      after: getEggSaleAuditSnapshot(sale),
      metadata: {
        invoiceNumber: sale.invoiceNumber,
        customer: sale.customer,
        totalAmount: sale.totalAmount,
        amountPaid: sale.amountPaid,
        creditApplied: sale.creditApplied,
        overpaymentCreditCreated: overpayment,
        balance: sale.balance,
        paymentStatus: sale.status,
      },
    });

    return res.status(201).json(sale);
  } catch (err) {
    console.error("CREATE SALE ERROR:", err);

    return res.status(400).json({
      message: err.message,
    });
  }
};

// =====================================================
// UPDATE SALE
//
// Managers and superadmins can correct invoice totals and
// original payment segments when financial history exists.
//
// Staff must use Add Payment to record additional receipts.
//
// Customer changes are prohibited once financial history exists.
// =====================================================

exports.updateSale = async (req, res) => {
  const session = await mongoose.startSession();

  let updatedSale = null;
  let auditBefore = null;
  let auditAfter = null;
  let auditMetadata = null;

  const operationKey = `egg-sale:${req.params.id}:edit:${new mongoose.Types.ObjectId()}`;

  try {
    await session.withTransaction(async () => {
      const sale = await EggSale.findById(req.params.id).session(session);

      if (!sale || (sale.isDeleted && !isSuperadmin(req)) || sale.isVoided) {
        const error = new Error("Sale not found or already voided.");
        error.statusCode = 404;
        throw error;
      }

      if (!(await hasTemporarySaleAccess(req, "egg", sale))) {
        const error = new Error(
          "This sale is older than 24 hours. Request temporary access from a superadmin.",
        );
        error.statusCode = 403;
        throw error;
      }

      const financialHistory = await hasSaleFinancialHistory(sale, session);
      const before = getEggSaleAuditSnapshot(sale);

      const {
        customerId,
        customer,
        phone,
        date,
        lineItems,
        discount,
        transportCharge,
        payments,
        amountPaid,
        paymentMethod,
        remarks,
      } = req.body;

      const customerChanged =
        (customerId !== undefined &&
          String(customerId || "") !== String(sale.customerId || "")) ||
        (customer !== undefined &&
          String(customer || "").trim() !== String(sale.customer || "").trim());

      const itemsChanged =
        lineItems !== undefined &&
        !sameLineItemValues(lineItems, sale.lineItems);

      const discountChanged =
        discount !== undefined &&
        roundMoney(discount || 0) !== roundMoney(sale.discount || 0);

      const transportChanged =
        transportCharge !== undefined &&
        roundMoney(transportCharge || 0) !==
          roundMoney(sale.transportCharge || 0);

      const paymentsChanged =
        Array.isArray(payments) &&
        !samePaymentSegments(payments, sale.payments);

      const amountPaidChanged =
        amountPaid !== undefined &&
        roundMoney(amountPaid || 0) !== roundMoney(sale.amountPaid || 0);

      const paymentMethodChanged =
        paymentMethod !== undefined &&
        String(paymentMethod) !== String(sale.paymentMethod || "");

      const paymentCorrectionRequested =
        paymentsChanged || amountPaidChanged || paymentMethodChanged;

      // ----------------------------------------------------
      // PAYMENT CORRECTION PERMISSIONS
      // ----------------------------------------------------

      // Managers and superadmins can correct original payment
      // methods and amounts on invoices with financial history.
      //
      // Staff must use Add Payment to record new receipts.
      if (
        financialHistory &&
        paymentCorrectionRequested &&
        !canEditSales(req)
      ) {
        const error = new Error(
          "Only managers and superadmins can correct original payment records. Staff must use Add Payment to record additional payments.",
        );
        error.statusCode = 403;
        throw error;
      }

      // ----------------------------------------------------
      // FINANCIAL DETAIL PERMISSIONS
      // ----------------------------------------------------

      if (
        financialHistory &&
        !canEditSales(req) &&
        (customerChanged || itemsChanged || discountChanged || transportChanged)
      ) {
        const error = new Error(
          "Only managers and superadmins can correct the financial details of an invoice with payment or customer-credit history.",
        );
        error.statusCode = 403;
        throw error;
      }

      // Customer identity must remain locked for everyone when
      // the invoice already has financial history.
      if (financialHistory && customerChanged) {
        const error = new Error(
          "The customer on an invoice with financial history cannot be changed. Customer credit must not be transferred between accounts.",
        );
        error.statusCode = 409;
        throw error;
      }

      // ----------------------------------------------------
      // CUSTOMER
      // ----------------------------------------------------

      if (!financialHistory) {
        if (customerId !== undefined) {
          if (customerId === null || customerId === "") {
            const manualName = String(customer || "").trim();

            if (!manualName) {
              throw new Error("Customer name is required.");
            }

            sale.customerId = null;
            sale.customer = manualName;
            sale.phone = String(phone || "").trim();
          } else {
            const resolvedCustomer = await resolveCustomer({
              customerId,
              customer,
              phone,
              session,
            });

            sale.customerId = resolvedCustomer.customerId;
            sale.customer = resolvedCustomer.customer;
            sale.phone = resolvedCustomer.phone;
          }
        } else {
          if (customer !== undefined) {
            const manualName = String(customer || "").trim();

            if (!manualName) {
              throw new Error("Customer name is required.");
            }

            sale.customer = manualName;
          }

          if (phone !== undefined) {
            sale.phone = String(phone || "").trim();
          }
        }
      } else if (phone !== undefined) {
        sale.phone = String(phone || "").trim();
      }

      // ----------------------------------------------------
      // DATE
      // ----------------------------------------------------

      if (date !== undefined) {
        const newDate = new Date(`${date}T12:00:00`);

        if (Number.isNaN(newDate.getTime())) {
          throw new Error("Invalid sale date.");
        }

        sale.date = newDate;
      }

      // ----------------------------------------------------
      // LINE ITEMS
      // ----------------------------------------------------

      if (lineItems !== undefined) {
        sale.lineItems = buildValidatedLineItems(lineItems);
      }

      // ----------------------------------------------------
      // DISCOUNT
      // ----------------------------------------------------

      if (discount !== undefined) {
        const value = Number(discount || 0);

        if (!Number.isFinite(value) || value < 0) {
          throw new Error("Invalid discount amount.");
        }

        sale.discount = value;
      }

      // ----------------------------------------------------
      // TRANSPORT
      // ----------------------------------------------------

      if (transportCharge !== undefined) {
        const value = Number(transportCharge || 0);

        if (!Number.isFinite(value) || value < 0) {
          throw new Error("Invalid transport charge.");
        }

        sale.transportCharge = value;
      }

      // ----------------------------------------------------
      // RECALCULATE INVOICE TOTAL
      // ----------------------------------------------------

      let itemsTotal = 0;

      if (Array.isArray(sale.lineItems) && sale.lineItems.length) {
        itemsTotal = sale.lineItems.reduce(
          (sum, item) => sum + Number(item.subtotal || 0),
          0,
        );
      } else {
        itemsTotal = getLegacySaleTotal(sale);
      }

      const previousTotal = roundMoney(sale.totalAmount || 0);

      const newTotal = roundMoney(
        Math.max(
          0,
          itemsTotal +
            Number(sale.transportCharge || 0) -
            Number(sale.discount || 0),
        ),
      );

      sale.totalAmount = newTotal;

      // ----------------------------------------------------
      // PAYMENT UPDATE: NO FINANCIAL HISTORY
      // ----------------------------------------------------

      if (!financialHistory) {
        if (Array.isArray(payments)) {
          const resolvedPayments = resolvePayments({
            payments,
            amountPaid,
            paymentMethod,
          });

          const paymentSummary = calculatePayment(
            sale.totalAmount,
            resolvedPayments,
            sale.creditApplied || 0,
          );

          if (paymentSummary.amountPaid > sale.totalAmount) {
            throw new Error(
              "Overpayments on existing invoices must be recorded through Add Payment so customer credit is created correctly.",
            );
          }

          sale.payments = resolvedPayments;
          sale.amountPaid = paymentSummary.amountPaid;
          sale.creditApplied = paymentSummary.creditApplied;
          sale.balance = paymentSummary.balance;
          sale.paymentMethod = paymentSummary.paymentMethod;
          sale.status = paymentSummary.status;
        } else if (amountPaid !== undefined || paymentMethod !== undefined) {
          let updatedAmountPaid = Number(sale.amountPaid || 0);

          if (amountPaid !== undefined) {
            const value = Number(amountPaid || 0);

            if (!Number.isFinite(value) || value < 0) {
              throw new Error("Invalid amount paid.");
            }

            updatedAmountPaid = value;
          }

          let updatedPaymentMethod = VALID_PAYMENT_METHODS.includes(
            sale.paymentMethod,
          )
            ? sale.paymentMethod
            : "Cash";

          if (paymentMethod !== undefined) {
            updatedPaymentMethod = String(paymentMethod).trim();

            if (!VALID_PAYMENT_METHODS.includes(updatedPaymentMethod)) {
              throw new Error(
                "Invalid payment method. Allowed methods are Cash, Transfer and POS.",
              );
            }
          }

          const legacyPayments =
            updatedAmountPaid > 0
              ? [
                  {
                    method: updatedPaymentMethod,
                    amount: roundMoney(updatedAmountPaid),
                    paidAt: new Date(),
                  },
                ]
              : [];

          const paymentSummary = calculatePayment(
            sale.totalAmount,
            legacyPayments,
            sale.creditApplied || 0,
          );

          if (paymentSummary.amountPaid > sale.totalAmount) {
            throw new Error(
              "Overpayments on existing invoices must be recorded through Add Payment so customer credit is created correctly.",
            );
          }

          sale.payments = legacyPayments;
          sale.amountPaid = paymentSummary.amountPaid;
          sale.creditApplied = paymentSummary.creditApplied;
          sale.balance = paymentSummary.balance;
          sale.paymentMethod = paymentSummary.paymentMethod;
          sale.status = paymentSummary.status;
        } else {
          const existingPayments =
            Array.isArray(sale.payments) && sale.payments.length
              ? normalizePayments(sale.payments)
              : Number(sale.amountPaid || 0) > 0
                ? [
                    {
                      method: VALID_PAYMENT_METHODS.includes(sale.paymentMethod)
                        ? sale.paymentMethod
                        : "Cash",
                      amount: roundMoney(sale.amountPaid),
                      paidAt: sale.updatedAt || new Date(),
                    },
                  ]
                : [];

          const paymentSummary = calculatePayment(
            sale.totalAmount,
            existingPayments,
            sale.creditApplied || 0,
          );

          sale.payments = existingPayments;
          sale.amountPaid = paymentSummary.amountPaid;
          sale.creditApplied = paymentSummary.creditApplied;
          sale.balance = paymentSummary.balance;
          sale.paymentMethod = paymentSummary.paymentMethod;
          sale.status = paymentSummary.status;
        }
      } else {
        // --------------------------------------------------
        // FINANCIAL RECONCILIATION: HISTORICAL INVOICES
        // --------------------------------------------------

        const previousCreditApplied = roundMoney(sale.creditApplied || 0);

        // Preserve existing payment segments, including legacy
        // invoices that have amountPaid but no payment array.
        let correctedPayments =
          Array.isArray(sale.payments) && sale.payments.length
            ? normalizePayments(sale.payments)
            : Number(sale.amountPaid || 0) > 0
              ? [
                  {
                    method: VALID_PAYMENT_METHODS.includes(sale.paymentMethod)
                      ? sale.paymentMethod
                      : "Cash",
                    amount: roundMoney(sale.amountPaid),
                    paidAt: sale.updatedAt || new Date(),
                  },
                ]
              : [];

        // --------------------------------------------------
        // MANAGER / SUPERADMIN: CORRECT ORIGINAL PAYMENTS
        // --------------------------------------------------

        if (Array.isArray(payments)) {
          correctedPayments = resolvePayments({
            payments,
            amountPaid,
            paymentMethod,
          });

          if (amountPaid !== undefined) {
            const submittedAmountPaid = Number(amountPaid);

            const calculatedAmountPaid = roundMoney(
              correctedPayments.reduce(
                (sum, payment) => sum + Number(payment.amount || 0),
                0,
              ),
            );

            if (
              !Number.isFinite(submittedAmountPaid) ||
              submittedAmountPaid < 0 ||
              roundMoney(submittedAmountPaid) !== calculatedAmountPaid
            ) {
              throw new Error(
                "The payment breakdown does not match the total amount paid.",
              );
            }
          }
        } else if (amountPaidChanged || paymentMethodChanged) {
          // Without a complete payment breakdown, a mixed payment
          // cannot safely be reconstructed from a single amount.
          if (correctedPayments.length > 1) {
            throw new Error(
              "Please submit the complete Cash, Transfer and POS payment breakdown when correcting a mixed payment invoice.",
            );
          }

          const currentAmount = roundMoney(
            correctedPayments.reduce(
              (sum, payment) => sum + Number(payment.amount || 0),
              0,
            ),
          );

          const nextAmount =
            amountPaid !== undefined ? Number(amountPaid) : currentAmount;

          if (!Number.isFinite(nextAmount) || nextAmount < 0) {
            throw new Error("Invalid amount paid.");
          }

          const currentMethod = correctedPayments[0]?.method || "Cash";

          const nextMethod =
            paymentMethod !== undefined
              ? String(paymentMethod).trim()
              : currentMethod;

          if (!VALID_PAYMENT_METHODS.includes(nextMethod)) {
            throw new Error(
              "Invalid payment method. Allowed methods are Cash, Transfer and POS.",
            );
          }

          correctedPayments =
            nextAmount > 0
              ? [
                  {
                    method: nextMethod,
                    amount: roundMoney(nextAmount),
                    paidAt: correctedPayments[0]?.paidAt || new Date(),
                  },
                ]
              : [];
        }

        const correctedAmountPaid = roundMoney(
          correctedPayments.reduce(
            (sum, payment) => sum + Number(payment.amount || 0),
            0,
          ),
        );

        sale.payments = correctedPayments;
        sale.amountPaid = correctedAmountPaid;

        // --------------------------------------------------
        // RESTORE EXCESS APPLIED CUSTOMER CREDIT
        // --------------------------------------------------

        const newCreditApplied = Math.min(previousCreditApplied, newTotal);

        const creditToRestore = roundMoney(
          previousCreditApplied - newCreditApplied,
        );

        if (creditToRestore > 0) {
          if (!sale.customerId) {
            throw new Error(
              "Cannot restore previously applied credit because this invoice has no registered customer.",
            );
          }

          await restoreCustomerCredit({
            customerId: sale.customerId,
            amount: creditToRestore,
            sale,
            user: req.user,
            session,
            referenceKey: `${operationKey}:applied-credit-restored`,
            description: `Applied credit returned after correcting invoice ${sale.invoiceNumber}.`,
            reason: `Invoice correction by ${req.user?.role || "authorized user"}.`,
          });
        }

        sale.creditApplied = newCreditApplied;

        // --------------------------------------------------
        // RECONCILE INVOICE OVERPAYMENT CREDIT
        // --------------------------------------------------

        const desiredOverpayment = Math.max(
          0,
          roundMoney(correctedAmountPaid + newCreditApplied - newTotal),
        );

        const overpaymentReconciliation = await reconcileInvoiceOverpayment({
          sale,
          desiredOverpayment,
          user: req.user,
          session,
          operationKey,
          reason: `Invoice correction. Previous total: ${previousTotal}; new total: ${newTotal}; previous payment: ${before.amountPaid}; corrected payment: ${correctedAmountPaid}.`,
        });

        // --------------------------------------------------
        // RECALCULATE PAYMENT STATUS
        // --------------------------------------------------

        const paymentSummary = calculatePayment(
          sale.totalAmount,
          correctedPayments,
          sale.creditApplied,
        );

        sale.amountPaid = paymentSummary.amountPaid;
        sale.creditApplied = paymentSummary.creditApplied;
        sale.balance = paymentSummary.balance;
        sale.status = paymentSummary.status;
        sale.paymentMethod = paymentSummary.paymentMethod;

        auditMetadata = {
          paymentCorrection: paymentCorrectionRequested,
          overpaymentCreditAdjustment: overpaymentReconciliation.adjustment,
          previousOverpaymentCredit: overpaymentReconciliation.previousCredit,
          newOverpaymentCredit: overpaymentReconciliation.newCredit,
        };
      }

      // ----------------------------------------------------
      // REMARKS
      // ----------------------------------------------------

      if (remarks !== undefined) {
        sale.remarks = String(remarks || "").trim();
      }

      await sale.save({ session });

      auditBefore = before;
      auditAfter = getEggSaleAuditSnapshot(sale);

      auditMetadata = {
        ...(auditMetadata || {}),
        invoiceNumber: sale.invoiceNumber,
        customer: sale.customer,
        previousTotal,
        newTotal,
        previousAmountPaid: before.amountPaid,
        newAmountPaid: sale.amountPaid,
        previousCreditApplied: before.creditApplied,
        newCreditApplied: sale.creditApplied,
        previousBalance: before.balance,
        newBalance: sale.balance,
        previousStatus: before.status,
        newStatus: sale.status,
        financialHistory,
        financialCorrection:
          financialHistory &&
          (previousTotal !== newTotal || paymentCorrectionRequested),
        paymentCorrection: financialHistory && paymentCorrectionRequested,
      };

      updatedSale = sale;
    });

    await logAudit(req, {
      action: "UPDATE",
      module: "Egg Sales",
      description: `Updated egg sale invoice ${updatedSale.invoiceNumber}`,
      entityId: updatedSale._id,
      entityName: updatedSale.invoiceNumber,
      before: auditBefore,
      after: auditAfter,
      metadata: auditMetadata,
    });

    await updatedSale.populate(
      "customerId",
      "name phone email address customerType isActive",
    );

    await updatedSale.populate("soldBy", "role name");

    return res.json(updatedSale);
  } catch (err) {
    console.error("UPDATE SALE ERROR:", err);

    return res.status(err.statusCode || 400).json({
      message: err.message,
    });
  } finally {
    await session.endSession();
  }
};

// =====================================================
// DELETE / VOID SALE
//
// Unpaid invoices without financial history can still be
// soft-deleted.
//
// Invoices with financial history can only be voided by
// superadmin. They are never physically deleted.
// =====================================================

exports.deleteSale = async (req, res) => {
  const session = await mongoose.startSession();

  let result = null;
  let auditBefore = null;
  let auditAfter = null;
  let auditAction = "";
  let auditDescription = "";
  let auditMetadata = null;

  const operationKey = `egg-sale:${req.params.id}:void:${new mongoose.Types.ObjectId()}`;

  try {
    await session.withTransaction(async () => {
      const sale = await EggSale.findOne({
        _id: req.params.id,
        isDeleted: false,
        isVoided: { $ne: true },
      }).session(session);

      if (!sale) {
        const error = new Error("Sale not found or already voided.");
        error.statusCode = 404;
        throw error;
      }

      // Only managers and superadmins may delete egg-sale records.
      if (!["manager", "superadmin"].includes(req.user?.role)) {
        const error = new Error(
          "Only managers and superadmins can delete egg-sale records.",
        );
        error.statusCode = 403;
        throw error;
      }

      // Managers must have access through the normal 24-hour window
      // or an approved temporary SaleAccessRequest.
      if (!(await hasTemporarySaleAccess(req, "egg", sale))) {
        const error = new Error(
          "This sale is older than 24 hours. Request temporary access from a superadmin before deleting it.",
        );
        error.statusCode = 403;
        throw error;
      }

      const financialHistory = await hasSaleFinancialHistory(sale, session);

      auditBefore = getEggSaleAuditSnapshot(sale);

      // ----------------------------------------------------
      // ORDINARY SOFT DELETE
      // ----------------------------------------------------

      if (!financialHistory) {
        sale.isDeleted = true;
        sale.deletedAt = new Date();
        sale.deletedBy = getRequesterId(req);

        await sale.save({ session });

        result = {
          type: "soft-delete",
          sale,
        };

        auditAction = "DELETE";
        const deletedByName =
          req.user?.name ||
          req.user?.fullName ||
          req.user?.username ||
          req.user?.email ||
          "Unknown user";
        const deletedByRole = req.user?.role || "unknown";

        auditDescription =
          `Soft-deleted egg sale invoice ${sale.invoiceNumber} by ` +
          `${deletedByName} (${deletedByRole})`;

        auditAfter = getEggSaleAuditSnapshot(sale);

        auditMetadata = {
          deletionType: "soft",
          invoiceNumber: sale.invoiceNumber,
          customer: sale.customer,
          totalAmount: sale.totalAmount,
          deletedBy: getRequesterId(req),
          deletedByName,
          deletedByRole,
          deletedAt: sale.deletedAt,
          deletedByManager: deletedByRole === "manager",
        };

        return;
      }
      // ----------------------------------------------------
      // FINANCIAL VOID
      // ----------------------------------------------------

      if (!isSuperadmin(req)) {
        const error = new Error(
          "This invoice has payment or customer-credit history. Only a superadmin can void it.",
        );
        error.statusCode = 403;
        throw error;
      }

      const reason = String(
        req.body?.reason || req.body?.voidReason || "",
      ).trim();

      if (!reason) {
        const error = new Error(
          "A reason is required when voiding an invoice.",
        );
        error.statusCode = 400;
        throw error;
      }

      if (reason.length > 1000) {
        const error = new Error(
          "The void reason cannot exceed 1,000 characters.",
        );
        error.statusCode = 400;
        throw error;
      }

      const amountPaid = roundMoney(sale.amountPaid || 0);
      const creditApplied = roundMoney(sale.creditApplied || 0);

      const netOverpaymentCredit = await getNetInvoiceOverpaymentCredit(
        sale,
        session,
      );

      if (
        (amountPaid > 0 || creditApplied > 0 || netOverpaymentCredit > 0) &&
        !sale.customerId
      ) {
        throw new Error(
          "This invoice has financial history but no registered customer account. It cannot be safely voided automatically. Manual financial reconciliation is required.",
        );
      }

      // First reverse any overpayment credit originally issued
      // from this invoice. This prevents double-counting when
      // the retained cash is converted into customer credit.
      if (netOverpaymentCredit > 0) {
        await reverseCustomerCredit({
          customerId: sale.customerId,
          amount: netOverpaymentCredit,
          sale,
          user: req.user,
          session,
          referenceKey: `${operationKey}:reverse-overpayment`,
          description: `Reverse invoice overpayment credit before voiding ${sale.invoiceNumber}.`,
          reason,
        });
      }

      // Restore credit previously applied to this invoice.
      if (creditApplied > 0) {
        await restoreCustomerCredit({
          customerId: sale.customerId,
          amount: creditApplied,
          sale,
          user: req.user,
          session,
          referenceKey: `${operationKey}:restore-applied-credit`,
          description: `Restore credit applied to voided invoice ${sale.invoiceNumber}.`,
          reason,
        });
      }

      // No refund workflow is currently implemented. Therefore,
      // cash retained by the farm becomes customer credit.
      if (amountPaid > 0) {
        await adjustCustomerCredit({
          customerId: sale.customerId,
          amount: amountPaid,
          direction: "credit",
          entryType: "adjustment",
          sale,
          user: req.user,
          session,
          referenceKey: `${operationKey}:retained-payment-credit`,
          description: `Retained payments converted to customer credit for voided invoice ${sale.invoiceNumber}.`,
          reason,
        });
      }

      // Keep the original invoice and its payment segments intact.
      // isVoided makes it inactive for operational reporting.
      sale.isVoided = true;
      sale.voidedAt = new Date();
      sale.voidedBy = getRequesterId(req);
      sale.voidReason = reason;

      await sale.save({ session });

      result = {
        type: "void",
        sale,
      };

      auditAction = "VOID";
      auditDescription = `Voided egg sale invoice ${sale.invoiceNumber}`;

      auditAfter = getEggSaleAuditSnapshot(sale);

      auditMetadata = {
        invoiceNumber: sale.invoiceNumber,
        customer: sale.customer,
        voidReason: reason,
        amountPaidConvertedToCredit: amountPaid,
        appliedCreditRestored: creditApplied,
        previousOverpaymentCreditReversed: netOverpaymentCredit,
        voidedBy: getRequesterId(req),
        voidedAt: sale.voidedAt,
      };
    });

    await logAudit(req, {
      action: auditAction,
      module: "Egg Sales",
      description: auditDescription,
      entityId: result.sale._id,
      entityName: result.sale.invoiceNumber,
      before: auditBefore,
      after: auditAfter,
      metadata: auditMetadata,
    });

    if (result.type === "void") {
      return res.json({
        message:
          "Invoice voided successfully. Its financial history has been preserved and the customer's credit has been reconciled.",
        sale: result.sale,
      });
    }

    return res.json({
      message: "Sale deleted successfully.",
    });
  } catch (err) {
    console.error("DELETE / VOID SALE ERROR:", err);

    return res.status(err.statusCode || 400).json({
      message: err.message,
    });
  } finally {
    await session.endSession();
  }
};

// =====================================================
// GET DELETED SALES
// =====================================================

exports.getDeletedSales = async (req, res) => {
  try {
    if (!isSuperadmin(req)) {
      return res.status(403).json({
        message: "Only superadmin can view deleted egg-sale records.",
      });
    }

    const sales = await EggSale.find({
      isDeleted: true,
    })
      .sort({ deletedAt: -1 })
      .populate("customerId", "name phone email address customerType")
      .populate("deletedBy", "role name")
      .populate("soldBy", "role name");

    return res.json(sales);
  } catch (err) {
    console.error("GET DELETED SALES ERROR:", err);

    return res.status(500).json({
      message: err.message,
    });
  }
};

// =====================================================
// RESTORE SALE
// =====================================================

exports.restoreSale = async (req, res) => {
  try {
    if (!isSuperadmin(req)) {
      return res.status(403).json({
        message: "Only superadmin can restore deleted sales.",
      });
    }

    const sale = await EggSale.findOne({
      _id: req.params.id,
      isDeleted: true,
    });

    if (!sale) {
      return res.status(404).json({
        message: "Deleted sale not found.",
      });
    }

    if (sale.isVoided) {
      return res.status(409).json({
        message:
          "A financially voided invoice cannot be restored. It must remain voided to preserve the financial audit trail.",
      });
    }

    const before = getEggSaleAuditSnapshot(sale);

    sale.isDeleted = false;
    sale.deletedAt = null;
    sale.deletedBy = null;

    await sale.save({
      validateBeforeSave: false,
    });

    await sale.populate(
      "customerId",
      "name phone email address customerType isActive",
    );

    await sale.populate("soldBy", "role name");

    await logAudit(req, {
      action: "RESTORE",
      module: "Egg Sales",
      description: `Restored egg sale invoice ${sale.invoiceNumber}`,
      entityId: sale._id,
      entityName: sale.invoiceNumber,
      before,
      after: getEggSaleAuditSnapshot(sale),
      metadata: {
        invoiceNumber: sale.invoiceNumber,
        customer: sale.customer,
        totalAmount: sale.totalAmount,
        restored: true,
      },
    });

    return res.json(sale);
  } catch (err) {
    console.error("RESTORE SALE ERROR:", err);

    return res.status(500).json({
      message: err.message,
    });
  }
};

// =====================================================
// GET SALES FOR CUSTOMER
// =====================================================

exports.getSalesByCustomer = async (req, res) => {
  try {
    const { customerId } = req.params;

    let customer;

    try {
      customer = await Customer.findOne({
        _id: customerId,
        isDeleted: false,
      }).select("name phone email address customerType isActive");
    } catch (err) {
      if (err.name === "CastError") {
        return res.status(400).json({
          message: "Invalid customer ID.",
        });
      }

      throw err;
    }

    if (!customer) {
      return res.status(404).json({
        message: "Customer not found.",
      });
    }

    const customerSaleFilter = {
      customerId,
      isDeleted: false,
      isVoided: { $ne: true },
    };

    if (!isSuperadmin(req)) {
      const cutoff = new Date(Date.now() - ACCESS_WINDOW_MS);
      const grantedIds = await getGrantedSaleIds(req, "egg");

      customerSaleFilter.$or = [
        { createdAt: { $gte: cutoff } },
        { _id: { $in: grantedIds } },
      ];
    }

    const sales = await EggSale.find(customerSaleFilter)
      .sort({ date: -1, createdAt: -1 })
      .select(
        "invoiceNumber customer phone date lineItems totalAmount amountPaid creditApplied balance status paymentMethod payments",
      );

    const totalPurchases = sales.reduce(
      (sum, sale) => sum + Number(sale.totalAmount || 0),
      0,
    );

    const totalPaid = sales.reduce(
      (sum, sale) => sum + Number(sale.amountPaid || 0),
      0,
    );

    const totalOutstanding = sales.reduce(
      (sum, sale) => sum + Number(sale.balance || 0),
      0,
    );

    const totalCreditApplied = sales.reduce(
      (sum, sale) => sum + Number(sale.creditApplied || 0),
      0,
    );

    const creditAccount = await CustomerCreditAccount.findOne({
      customerId,
    }).lean();

    const totalCrates = sales.reduce((sum, sale) => {
      const saleCrates = Array.isArray(sale.lineItems)
        ? sale.lineItems.reduce(
            (lineSum, item) => lineSum + Number(item.cratesSold || 0),
            0,
          )
        : 0;

      return sum + saleCrates;
    }, 0);

    return res.json({
      customer,
      sales,
      summary: {
        transactionCount: sales.length,
        totalPurchases,
        totalPaid,
        totalOutstanding,
        totalCreditApplied,
        availableCredit: Number(creditAccount?.balance || 0),
        totalCrates,
      },
    });
  } catch (err) {
    console.error("GET CUSTOMER SALES ERROR:", err);

    return res.status(500).json({
      message: err.message,
    });
  }
};
