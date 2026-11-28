const CustomerCreditAccount = require("../models/CustomerCreditAccount");
const CustomerCreditLedger = require("../models/CustomerCreditLedger");

// ============================================================
// MONEY HELPERS
// ============================================================

const roundMoney = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const validateCreditAmount = (value) => {
  const amount = roundMoney(value);

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Credit amount must be greater than zero.");
  }

  return amount;
};

// ============================================================
// ACCOUNT HELPERS
// ============================================================

const getOrCreateCreditAccount = async (customerId, session) => {
  if (!customerId) {
    throw new Error("A registered customer is required for customer credit.");
  }

  return CustomerCreditAccount.findOneAndUpdate(
    { customerId },
    {
      $setOnInsert: {
        customerId,
        balance: 0,
        revision: 0,
      },
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true,
      session,
    },
  );
};

// ============================================================
// LEDGER HELPERS
// ============================================================

const getUserDetails = (user) => ({
  createdBy: user?.id || user?._id || null,
  createdByName: user?.name || "",
  createdByRole: user?.role || "",
});

const findExistingReference = async ({
  referenceKey,
  customerId,
  amount,
  direction,
  entryType,
  session,
}) => {
  if (!referenceKey) return null;

  const existing = await CustomerCreditLedger.findOne({
    referenceKey,
  }).session(session || null);

  if (!existing) return null;

  const sameOperation =
    String(existing.customerId) === String(customerId) &&
    roundMoney(existing.amount) === roundMoney(amount) &&
    existing.direction === direction &&
    existing.entryType === entryType;

  if (!sameOperation) {
    throw new Error(
      "This credit reference has already been used for a different financial operation.",
    );
  }

  return existing;
};

const createLedgerEntry = async ({
  customerId,
  amount,
  direction,
  entryType,
  sale,
  user,
  session,
  description,
  reason,
  referenceKey,
  balanceAfter,
}) => {
  const userDetails = getUserDetails(user);

  const [entry] = await CustomerCreditLedger.create(
    [
      {
        customerId,
        entryType,
        direction,
        amount,
        balanceAfter,
        saleId: sale?._id || null,
        invoiceNumber: sale?.invoiceNumber || "",
        referenceKey,
        description: description || "",
        reason: reason || "",
        ...userDetails,
      },
    ],
    { session },
  );

  return entry;
};

// ============================================================
// ATOMIC CREDIT ADJUSTMENT
//
// direction: "credit" increases customer credit.
// direction: "debit" decreases customer credit.
//
// Used for:
// - Financial corrections.
// - Reversing previously issued credit.
// - Restoring credit applied to a voided invoice.
// - Converting retained payments into customer credit.
// ============================================================

const adjustCustomerCredit = async ({
  customerId,
  amount,
  direction,
  sale,
  user,
  session,
  description,
  reason,
  referenceKey,
  entryType = "adjustment",
}) => {
  const adjustmentAmount = validateCreditAmount(amount);

  if (!["credit", "debit"].includes(direction)) {
    throw new Error(
      'Credit adjustment direction must be either "credit" or "debit".',
    );
  }

  if (
    !["credit_created", "credit_applied", "refund", "adjustment"].includes(
      entryType,
    )
  ) {
    throw new Error("Invalid customer credit ledger entry type.");
  }

  if (direction === "credit" && entryType === "credit_applied") {
    throw new Error(
      "A credit application cannot increase the customer's credit balance.",
    );
  }

  if (direction === "debit" && entryType === "credit_created") {
    throw new Error(
      "A credit creation entry cannot decrease the customer's credit balance.",
    );
  }

  // Prevent duplicate financial operations when a reference is reused.
  const existingEntry = await findExistingReference({
    referenceKey,
    customerId,
    amount: adjustmentAmount,
    direction,
    entryType,
    session,
  });

  if (existingEntry) {
    const account = await CustomerCreditAccount.findOne({
      customerId,
    }).session(session || null);

    return {
      account,
      entry: existingEntry,
      alreadyProcessed: true,
    };
  }

  const account = await getOrCreateCreditAccount(customerId, session);

  let updatedAccount;

  if (direction === "credit") {
    updatedAccount = await CustomerCreditAccount.findOneAndUpdate(
      {
        _id: account._id,
      },
      {
        $inc: {
          balance: adjustmentAmount,
          revision: 1,
        },
      },
      {
        new: true,
        session,
        runValidators: true,
      },
    );
  } else {
    // Never allow a credit reversal to create a negative balance.
    updatedAccount = await CustomerCreditAccount.findOneAndUpdate(
      {
        _id: account._id,
        balance: {
          $gte: adjustmentAmount,
        },
      },
      {
        $inc: {
          balance: -adjustmentAmount,
          revision: 1,
        },
      },
      {
        new: true,
        session,
        runValidators: true,
      },
    );

    if (!updatedAccount) {
      throw new Error(
        "This adjustment cannot be completed because the customer has already used some of the credit. The available credit is insufficient for this reversal. Manual financial reconciliation is required.",
      );
    }
  }

  const entry = await createLedgerEntry({
    customerId,
    amount: adjustmentAmount,
    direction,
    entryType,
    sale,
    user,
    session,
    description:
      description ||
      (direction === "credit"
        ? "Customer credit balance adjustment."
        : "Customer credit reversal."),
    reason,
    referenceKey,
    balanceAfter: roundMoney(updatedAccount.balance),
  });

  return {
    account: updatedAccount,
    entry,
    alreadyProcessed: false,
  };
};

// ============================================================
// CREATE CUSTOMER CREDIT
//
// Used when:
// - A customer pays more than an invoice total.
// - An additional payment creates an overpayment.
// ============================================================

const addCustomerCredit = async ({
  customerId,
  amount,
  sale,
  user,
  session,
  description,
  reason,
  referenceKey,
}) => {
  return adjustCustomerCredit({
    customerId,
    amount,
    direction: "credit",
    entryType: "credit_created",
    sale,
    user,
    session,
    description: description || "Customer credit created from an overpayment.",
    reason,
    referenceKey,
  });
};

// ============================================================
// APPLY CUSTOMER CREDIT
//
// Used when an existing customer credit balance is applied
// manually to an egg sale.
// ============================================================

const applyCustomerCredit = async ({
  customerId,
  amount,
  sale,
  user,
  session,
  description,
  referenceKey,
}) => {
  return adjustCustomerCredit({
    customerId,
    amount,
    direction: "debit",
    entryType: "credit_applied",
    sale,
    user,
    session,
    description: description || "Customer credit applied to an egg sale.",
    referenceKey,
  });
};

// ============================================================
// REVERSE CUSTOMER CREDIT
//
// Used when previously issued credit must be reversed,
// such as during an invoice correction or void operation.
//
// The operation fails if the customer has already spent
// the credit and the remaining balance is insufficient.
// ============================================================

const reverseCustomerCredit = async ({
  customerId,
  amount,
  sale,
  user,
  session,
  description,
  reason,
  referenceKey,
}) => {
  return adjustCustomerCredit({
    customerId,
    amount,
    direction: "debit",
    entryType: "adjustment",
    sale,
    user,
    session,
    description: description || "Previously issued customer credit reversed.",
    reason,
    referenceKey,
  });
};

// ============================================================
// RESTORE CUSTOMER CREDIT
//
// Used when credit previously applied to an invoice must
// be returned to the customer, such as when voiding that
// invoice.
// ============================================================

const restoreCustomerCredit = async ({
  customerId,
  amount,
  sale,
  user,
  session,
  description,
  reason,
  referenceKey,
}) => {
  return adjustCustomerCredit({
    customerId,
    amount,
    direction: "credit",
    entryType: "adjustment",
    sale,
    user,
    session,
    description:
      description || "Customer credit restored following invoice correction.",
    reason,
    referenceKey,
  });
};

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  roundMoney,
  validateCreditAmount,
  getOrCreateCreditAccount,

  addCustomerCredit,
  applyCustomerCredit,

  adjustCustomerCredit,
  reverseCustomerCredit,
  restoreCustomerCredit,
};
