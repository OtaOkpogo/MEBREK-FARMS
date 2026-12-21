const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Admin = require("../models/Admin");

// ============================================================
// AUTHENTICATION
// ============================================================

const protect = async (req, res, next) => {
  // 1. Check authorization header
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({
      message: "No token provided",
    });
  }

  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      message: "Malformed authorization header",
    });
  }

  const token = authHeader.slice(7).trim();

  if (!token) {
    return res.status(401).json({
      message: "Malformed authorization header",
    });
  }

  // 2. Check JWT configuration
  if (!process.env.JWT_SECRET) {
    console.error("AUTH ERROR: JWT_SECRET is not configured");

    return res.status(500).json({
      message: "Authentication service configuration error",
    });
  }

  // 3. Verify JWT signature and expiration
  let decoded;

  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return res.status(401).json({
      message: "Invalid or expired token",
    });
  }

  // 4. Extract and validate account ID
  const adminId = decoded.id || decoded._id;

  if (!adminId || !mongoose.Types.ObjectId.isValid(adminId)) {
    return res.status(401).json({
      message: "Invalid authentication identity",
    });
  }

  // 5. Verify current account against MongoDB
  try {
    const admin = await Admin.findById(adminId)
      .select("_id name email role status workerId tokenVersion")
      .lean();

    // Account deleted or no longer exists
    if (!admin) {
      return res.status(401).json({
        message: "Account no longer exists. Please log in again.",
      });
    }

    // Account disabled by Superadmin
    if (admin.status !== "active") {
      return res.status(401).json({
        message: "Your account is disabled. Please contact Superadmin.",
      });
    }

    // Reject tokens issued before a password reset.
    if (Number(decoded.tokenVersion || 0) !== Number(admin.tokenVersion || 0)) {
      return res.status(401).json({
        message: "Your session is no longer valid. Please log in again.",
      });
    }

    // Validate current database role
    const allowedRoles = ["superadmin", "manager", "staff"];

    if (!allowedRoles.includes(admin.role)) {
      return res.status(403).json({
        message: "Invalid account permissions",
      });
    }

    // 6. Use current database information,
    // not potentially outdated JWT role information.
    req.user = {
      ...decoded,
      id: String(admin._id),
      _id: String(admin._id),
      name: admin.name,
      email: admin.email,
      role: admin.role,
      status: admin.status,
      workerId: admin.workerId || null,
    };

    // 7. Preserve compatibility with existing controllers
    req.admin = {
      ...req.user,
      id: String(admin._id),
      _id: String(admin._id),
    };

    return next();
  } catch (error) {
    console.error("AUTH ACCOUNT LOOKUP ERROR:", error.message);

    return res.status(503).json({
      message: "Authentication service temporarily unavailable",
    });
  }
};

// ============================================================
// ROLE AUTHORIZATION
// ============================================================

const allowRoles = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        message: "Authentication required",
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        message: "You do not have permission to perform this action",
      });
    }

    return next();
  };
};

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  protect,
  allowRoles,
};
