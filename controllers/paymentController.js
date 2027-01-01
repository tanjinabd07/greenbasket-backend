const Stripe = require("stripe");
const { ObjectId } = require("mongodb");
const { randomBytes } = require("crypto");
const { getDB } = require("../config/db");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// টাকায়; বদলালে client-এর lib/pricing.ts-ও বদলাতে হবে
const DELIVERY_CHARGE = 60;

const restoreStock = async (db, items) => {
  for (const item of items) {
    await db
      .collection("products")
      .updateOne(
        { _id: new ObjectId(item.productId) },
        { $inc: { stock: item.quantity } },
      );
  }
};

const createCheckoutSession = async (req, res) => {
  let orderId;

  try {
    const { items } = req.body;
    const paymentMethod = req.body.paymentMethod === "cod" ? "cod" : "card";
    const delivery = {
      name: String(req.body.delivery?.name || "").trim(),
      phone: String(req.body.delivery?.phone || "").trim(),
      address: String(req.body.delivery?.address || "").trim(),
    };

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Your cart is empty.",
      });
    }

    if (!delivery.name || !delivery.phone || !delivery.address) {
      return res.status(400).json({
        success: false,
        message: "Name, contact number and delivery address are required.",
      });
    }

    const db = getDB();
    const userId = String(req.user.id);

    // Combine duplicate products
    const quantities = new Map();

    for (const item of items) {
      const productId = String(item.productId || "");
      const quantity = Number(item.quantity);

      if (
        !ObjectId.isValid(productId) ||
        !Number.isInteger(quantity) ||
        quantity < 1
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid product or quantity.",
        });
      }

      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }

    const orderItems = [];
    const lineItems = [];
    let totalAmount = 0;
    let subtotal = 0;

    for (const [productId, quantity] of quantities) {
      const product = await db.collection("products").findOne({
        _id: new ObjectId(productId),
        isActive: { $ne: false },
      });

      if (!product) {
        return res.status(404).json({
          success: false,
          message: "A product in your cart was not found.",
        });
      }

      if (Number(product.stock) < quantity) {
        return res.status(400).json({
          success: false,
          message: `${product.name} does not have enough stock.`,
        });
      }

      const price = Number(product.price);
      const discount = Number(product.discount || 0);

      if (
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isFinite(discount) ||
        discount < 0 ||
        discount >= 100
      ) {
        return res.status(400).json({
          success: false,
          message: `Invalid price or discount for ${product.name}.`,
        });
      }

      const finalPrice = price * (1 - discount / 100);
      const unitAmount = Math.round(finalPrice * 100);

      if (unitAmount < 1) {
        return res.status(400).json({
          success: false,
          message: `Invalid checkout amount for ${product.name}.`,
        });
      }

      const itemTotal = unitAmount * quantity;
      totalAmount += itemTotal;
      subtotal += Math.round(price * 100) * quantity;

      orderItems.push({
        productId: String(product._id),
        managerId: String(product.managerId || ""),
        storeName: product.storeName || "",
        name: product.name,
        image: product.image || "",
        price,
        discount,
        finalPrice: unitAmount / 100,
        quantity,
      });

      lineItems.push({
        price_data: {
          currency: "bdt",
          product_data: {
            name: product.name,
          },
          unit_amount: unitAmount,
        },
        quantity,
      });
    }

    const orderNumber = `GB-${Date.now()}-${randomBytes(3).toString("hex").toUpperCase()}`;

    const discountAmount = subtotal - totalAmount;
    totalAmount += DELIVERY_CHARGE * 100;
    lineItems.push({
      price_data: {
        currency: "bdt",
        product_data: { name: "Delivery Charge" },
        unit_amount: DELIVERY_CHARGE * 100,
      },
      quantity: 1,
    });

    const order = {
      orderNumber,
      userId,
      delivery,
      items: orderItems,
      subtotal: subtotal / 100,
      discountAmount: discountAmount / 100,
      deliveryCharge: DELIVERY_CHARGE,
      totalAmount: totalAmount / 100,
      paymentMethod,
      currency: "bdt",
      orderStatus: "pending",
      paymentStatus: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    // Cash on Delivery: order দেওয়ার সময়ই stock কমে
    const reserved = [];
    if (paymentMethod === "cod") {
      for (const item of orderItems) {
        const result = await db.collection("products").updateOne(
          { _id: new ObjectId(item.productId), stock: { $gte: item.quantity } },
          { $inc: { stock: -item.quantity }, $set: { updatedAt: new Date() } },
        );

        if (result.modifiedCount === 0) {
          await restoreStock(db, reserved);
          return res.status(400).json({
            success: false,
            message: `${item.name} does not have enough stock.`,
          });
        }
        reserved.push(item);
      }
    }

    let orderResult;
    try {
      orderResult = await db.collection("orders").insertOne(order);
    } catch (error) {
      await restoreStock(db, reserved);
      throw error;
    }
    orderId = orderResult.insertedId;

    if (paymentMethod === "cod") {
      await db.collection("payments").insertOne({
        orderId,
        orderNumber,
        userId,
        transactionId: null,
        amount: totalAmount / 100,
        currency: "bdt",
        paymentMethod,
        paymentStatus: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      return res.status(200).json({ success: true, orderNumber });
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: lineItems,

      success_url: `${process.env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,

      cancel_url: `${process.env.CLIENT_URL}/payment/cancel?order_id=${orderId}`,

      client_reference_id: String(orderId),

      metadata: {
        orderId: String(orderId),
        orderNumber,
        userId,
      },

      payment_intent_data: {
        metadata: {
          orderId: String(orderId),
          orderNumber,
          userId,
        },
      },
    });

    await db.collection("orders").updateOne(
      { _id: orderId },
      {
        $set: {
          stripeSessionId: session.id,
          updatedAt: new Date(),
        },
      },
    );

    await db.collection("payments").insertOne({
      orderId,
      orderNumber,
      userId,
      stripeSessionId: session.id,
      transactionId: null,
      amount: totalAmount / 100,
      currency: "bdt",
      paymentMethod: "card",
      paymentStatus: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    return res.status(200).json({
      success: true,
      url: session.url,
      orderNumber,
    });
  } catch (error) {
    console.error("Checkout Creation Error:", error);

    // Mark the order as failed if Checkout creation fails
    if (orderId && req.body.paymentMethod !== "cod") {
      try {
        await getDB()
          .collection("orders")
          .updateOne(
            { _id: orderId },
            {
              $set: {
                orderStatus: "payment_failed",
                paymentStatus: "failed",
                updatedAt: new Date(),
              },
            },
          );
      } catch (updateError) {
        console.error("Order Update Error:", updateError);
      }
    }

    return res.status(500).json({
      success: false,
      message: "Unable to create checkout session.",
    });
  }
};

module.exports = { createCheckoutSession };
