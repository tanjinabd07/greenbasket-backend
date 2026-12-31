
const { OAuth2Client } = require("google-auth-library");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { getDB } = require("../config/db");

const googleClient = new OAuth2Client(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_CALLBACK_URL
);

const API_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

const startGoogleAuth = (req, res) => {
  try {
    const state = crypto.randomBytes(32).toString("hex");

    res.cookie("google_oauth_state", state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 10 * 60 * 1000,
      path: "/api/auth/google",
    });

    const url = googleClient.generateAuthUrl({
      access_type: "online",
      scope: ["openid", "email", "profile"],
      prompt: "select_account",
      state,
    });

    return res.redirect(url);
  } catch (error) {
    console.error("Google Auth Start Error:", error.message);

    return res.redirect(
      `${process.env.CLIENT_URL}/login?error=google_auth_failed`
    );
  }
};

const googleAuthCallback = async (req, res) => {
  try {
    const { code, state } = req.query;
    const savedState = req.cookies.google_oauth_state;

    res.clearCookie("google_oauth_state", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/auth/google",
    });

    if (
      !code ||
      !state ||
      !savedState ||
      typeof state !== "string" ||
      typeof savedState !== "string" ||
      state !== savedState
    ) {
      return res.redirect(
        `${process.env.CLIENT_URL}/login?error=invalid_google_state`
      );
    }

    const { tokens } = await googleClient.getToken(code);

    if (!tokens.id_token) {
      throw new Error("Google ID token not received.");
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: tokens.id_token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const googleUser = ticket.getPayload();

    if (
      !googleUser ||
      !googleUser.email ||
      !googleUser.email_verified ||
      !googleUser.sub
    ) {
      throw new Error("Google account verification failed.");
    }

    const db = getDB();
    const email = googleUser.email.toLowerCase();

    let user = await db.collection("users").findOne({ email });

    if (user) {
      await db.collection("users").updateOne(
        { _id: user._id },
        {
          $set: {
            googleId: googleUser.sub,
            updatedAt: new Date(),
          },
        }
      );
    } else {
      const newUser = {
        name: googleUser.name || "GreenBasket User",
        email,
        photoURL: googleUser.picture || "",
        role: "customer",
        googleId: googleUser.sub,
        provider: "google",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await db.collection("users").insertOne(newUser);

      user = {
        ...newUser,
        _id: result.insertedId,
      };
    }

    const token = jwt.sign(
      {
        id: user._id.toString(),
        email: user.email,
        role: user.role,
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.cookie("greenbasket_token", token, API_COOKIE_OPTIONS);

    const dashboard =
      user.role === "admin"
        ? "/dashboard/admin"
        : user.role === "manager"
          ? "/dashboard/manager"
          : "/dashboard/customer";

    return res.redirect(`${process.env.CLIENT_URL}${dashboard}`);
  } catch (error) {
    console.error("Google Authentication Error:", error.message);

    return res.redirect(
      `${process.env.CLIENT_URL}/login?error=google_auth_failed`
    );
  }
};

module.exports = {
  startGoogleAuth,
  googleAuthCallback,
};
