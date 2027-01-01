const Stripe = require("stripe");
const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const handleStripeWebhook = async (req, res) => {
  const signature = req.headers["stripe-signature"];

  let event;

  // Verify Stripe webhook signature
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (error) {
    console.error("Webhook Signature Error:", error.message);
    return res.status(400).send(`Webhook Error: ${error.message}`);
  }

  const db = getDB();

  // Ignore unrelated Stripe events
  const supportedEvents = [
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ];

  if (!supportedEvents.includes(event.type)) {
    return res.status(200).json({ received: true });
  }

  // Prevent duplicate event processing
  try {
    await db.collection("stripeEvents").insertOne({
      _id: event.id,
      type: event.type,
      createdAt: new Date(),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(200).json({
        received: true,
        message: "Event already processed.",
      });
    }

    console.error("Webhook Event Error:", error);
    return res.status(500).json({ received: false });
  }

  try {
    const session = event.data.object;

    const orderId = session.metadata?.orderId;
    const orderQuery =
      orderId && ObjectId.isValid(orderId)
        ? { _id: new ObjectId(orderId) }
        : { stripeSessionId: session.id };

    const order = await db.collection("orders").findOne(orderQuery);

    if (!order) {
      throw new Error(`Order not found for Stripe session ${session.id}`);
    }

    const paymentCollection = db.collection("payments");
    const orderCollection = db.collection("orders");

    // Handle expired or failed checkout
    if (
      event.type === "checkout.session.expired" ||
      event.type === "checkout.session.async_payment_failed"
    ) {
      await orderCollection.updateOne(
        {
          _id: order._id,
          paymentStatus: "pending",
        },
        {
          $set: {
            paymentStatus: "failed",
            orderStatus: "payment_failed",
            updatedAt: new Date(),
          },
        },
      );

      await paymentCollection.updateOne(
        { stripeSessionId: session.id, paymentStatus: "pending" },
        {
          $set: {
            paymentStatus: "failed",
            updatedAt: new Date(),
          },
        },
      );

      return res.status(200).json({ received: true });
    }

    // Only continue when Stripe confirms payment
    if (session.payment_status !== "paid") {
      return res.status(200).json({
        received: true,
        message: "Payment is not completed yet.",
      });
    }

    // Claim this order so duplicate events cannot reduce stock twice
    const claim = await orderCollection.updateOne(
      {
        _id: order._id,
        paymentStatus: "pending",
      },
      {
        $set: {
          paymentStatus: "processing",
          updatedAt: new Date(),
        },
      },
    );

    if (claim.modifiedCount === 0) {
      return res.status(200).json({
        received: true,
        message: "Order already processed.",
      });
    }

    // Decrease stock only after successful payment
    const updatedProducts = [];

    for (const item of order.items) {
      const result = await db.collection("products").updateOne(
        {
          _id: new ObjectId(item.productId),
          stock: { $gte: item.quantity },
        },
        {
          $inc: {
            stock: -item.quantity,
          },
          $set: {
            updatedAt: new Date(),
          },
        },
      );

      if (result.modifiedCount === 0) {
        // Restore stock already deducted for this order
        for (const updatedId of updatedProducts) {
          await db.collection("products").updateOne(
            { _id: new ObjectId(updatedId.productId) },
            {
              $inc: {
                stock: updatedId.quantity,
              },
            },
          );
        }

        await orderCollection.updateOne(
          { _id: order._id },
          {
            $set: {
              paymentStatus: "paid",
              transactionId: String(session.payment_intent || ""),
              paidAt: new Date(),
              orderStatus: "inventory_issue",
              inventoryIssue: true,
              updatedAt: new Date(),
            },
          },
        );

        await paymentCollection.updateOne(
          { stripeSessionId: session.id },
          {
            $set: {
              paymentStatus: "paid",
              transactionId: String(session.payment_intent || ""),
              paidAt: new Date(),
              amount: session.amount_total / 100,
              currency: session.currency,
              updatedAt: new Date(),
            },
          },
        );

        console.error(
          "Payment succeeded but stock was insufficient:",
          order.orderNumber,
        );

        return res.status(200).json({
          received: true,
          message: "Payment received. Inventory requires review.",
        });
      }

      updatedProducts.push({
        productId: item.productId,
        quantity: item.quantity,
      });
    }

    // Mark order and payment as successful
    await orderCollection.updateOne(
      { _id: order._id },
      {
        $set: {
          paymentStatus: "paid",
          transactionId: String(session.payment_intent || ""),
          paidAt: new Date(),
          orderStatus: "confirmed",
          updatedAt: new Date(),
        },
      },
    );

    await paymentCollection.updateOne(
      { stripeSessionId: session.id },
      {
        $set: {
          paymentStatus: "paid",
          transactionId: String(session.payment_intent || ""),
          paidAt: new Date(),
          amount: session.amount_total / 100,
          currency: session.currency,
          updatedAt: new Date(),
        },
      },
    );

    console.log("Payment completed:", order.orderNumber);

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Webhook Processing Error:", error);

    // Allow Stripe to retry if processing failed
    await db.collection("stripeEvents").deleteOne({
      _id: event.id,
    });

    return res.status(500).json({ received: false });
  }
};

module.exports = { handleStripeWebhook };
