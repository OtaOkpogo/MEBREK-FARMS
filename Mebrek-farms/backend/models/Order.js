const mongoose = require("mongoose");

const orderItemSchema = new mongoose.Schema(
  {
    productName: {
      type: String,
      required: true,
      trim: true,
    },
    productType: {
      type: String,
      enum: ["Eggs", "Manure", "Other"],
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0.01,
    },
    unit: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { _id: false },
);

const approvedOrderItemSchema = new mongoose.Schema(
  {
    productName: {
      type: String,
      required: true,
      trim: true,
    },
    productType: {
      type: String,
      enum: ["Eggs", "Manure", "Other"],
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0.01,
    },
    unit: {
      type: String,
      required: true,
      trim: true,
    },
    unitPrice: {
      type: Number,
      required: true,
      min: 0,
    },
    lineTotal: {
      type: Number,
      required: true,
      min: 0,
    },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    // Existing customer information
    name: { type: String, required: true, trim: true },
    contact: { type: String, required: true, trim: true },
    email: { type: String, required: false, trim: true, lowercase: true },
    message: { type: String, required: true, trim: true },

    // Existing order status - retained for compatibility
    status: {
      type: String,
      enum: ["Pending", "Contacted", "Completed", "Cancelled"],
      default: "Pending",
      index: true,
    },

    // Existing booking information
    bookingNumber: {
      type: Number,
      unique: true,
      sparse: true,
      index: true,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      default: null,
      index: true,
    },
    productType: {
      type: String,
      enum: ["Eggs", "Manure", "Other"],
      default: null,
    },
    quantity: { type: Number, min: 0, default: null },
    quantityUnit: { type: String, trim: true, default: "" },

    // New customer-requested items
    requestedItems: {
      type: [orderItemSchema],
      default: [],
    },

    // New farm-approved items and locked prices
    approvedItems: {
      type: [approvedOrderItemSchema],
      default: [],
    },

    // Farm approval workflow
    approvalStatus: {
      type: String,
      enum: ["Pending", "Approved", "Rejected"],
      default: "Pending",
      index: true,
    },
    approvalNotes: {
      type: String,
      trim: true,
      default: "",
    },
    approvedAmount: {
      type: Number,
      min: 0,
      default: null,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },

    // Payment workflow
    paymentStatus: {
      type: String,
      enum: ["Unpaid", "Paid", "Failed", "Refunded"],
      default: "Unpaid",
      index: true,
    },
    paymentProvider: {
      type: String,
      enum: ["Paystack"],
      default: null,
    },
    paymentReference: {
      type: String,
      unique: true,
      sparse: true,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    reservationExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },

    // Existing advance-booking information
    bookingAt: { type: Date, default: Date.now, index: true },
    nextContactAt: { type: Date, default: null, index: true },
    contactStatus: {
      type: String,
      enum: [
        "Not Scheduled",
        "Scheduled",
        "Contacted",
        "No Answer",
        "Reschedule",
        "Completed",
      ],
      default: "Not Scheduled",
      index: true,
    },
    collectionAt: { type: Date, default: null, index: true },
    bookingNotes: { type: String, trim: true, default: "" },
    source: {
      type: String,
      enum: ["Website", "Manual"],
      default: "Website",
      index: true,
    },
    createdBy: {
      id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Admin",
        default: null,
      },
      name: { type: String, default: "" },
    },
  },
  { timestamps: true },
);

orderSchema.index({ name: "text", contact: "text", message: "text" });
orderSchema.index({ status: 1, bookingAt: 1 });
orderSchema.index({ contactStatus: 1, nextContactAt: 1 });
orderSchema.index({ approvalStatus: 1, paymentStatus: 1 });

module.exports = mongoose.model("Order", orderSchema);
