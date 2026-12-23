const express = require("express");
const router = express.Router();

const { protect, allowRoles } = require("../middleware/authMiddleware");

const {
  createOrder,
  getOrders,
  createManualBooking,
  updateOrderStatus,
  updateBookingDetails,
  deleteOrder,
  approveOrder,
  rejectOrder,
} = require("../controllers/orderController");

// PUBLIC — website order submission.
router.post("/", createOrder);

// PROTECTED — admin routes.
router.get("/", protect, getOrders);
router.post("/booking", protect, createManualBooking);

router.put(
  "/:id/approve",
  protect,
  allowRoles("superadmin", "manager"),
  approveOrder,
);

router.put(
  "/:id/reject",
  protect,
  allowRoles("superadmin", "manager"),
  rejectOrder,
);

router.put("/:id/status", protect, updateOrderStatus);
router.put("/:id/booking-details", protect, updateBookingDetails);
router.delete("/:id", protect, deleteOrder);

module.exports = router;
