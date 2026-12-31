const { jwtVerify, createRemoteJWKSet } = require("jose");
const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");

const AUTH_URL = (
  process.env.BETTER_AUTH_URL || "http://localhost:3000"
).replace(/\/$/, "");

const JWKS = createRemoteJWKSet(new URL(`${AUTH_URL}/api/auth/jwks`));

const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    const token = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7)
      : req.cookies?.greenbasket_token;

    if (!token) {
      return res.status(401).json({
        message: "Unauthorized. Please login first.",
      });
    }

        const { payload } = await jwtVerify(token, JWKS, {
          issuer: AUTH_URL,
          audience: AUTH_URL,
        });

    if (!payload.sub || !payload.role) {
      return res.status(401).json({
        message: "Invalid authentication token.",
      });
    }

    const userId = payload.id || payload.sub;

    // Check Manager account status
    if (payload.role === "manager") {
      const db = getDB();

      const managerQuery = ObjectId.isValid(userId)
        ? {
            $or: [{ _id: new ObjectId(userId) }, { _id: userId }],
          }
        : { _id: userId };

      const manager = await db.collection("user").findOne(managerQuery, {
        projection: { isActive: 1, role: 1 },
      });

      // Block only when the matching account is explicitly inactive.
      if (manager && manager.isActive === false) {
        return res.status(403).json({
          message: "Your manager account has been deactivated.",
        });
      }
    }

    req.user = {
      id: userId,
      email: payload.email,
      name: payload.name,
      role: payload.role,
    };

    next();
  } catch (error) {
    console.error("Token Verification Error:", error.message);

    return res.status(401).json({
      message: "Session expired or invalid. Please login again.",
    });
  }
};

const verifyRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: "You do not have permission to access this resource.",
      });
    }

    next();
  };
};

module.exports = { verifyToken, verifyRole };
