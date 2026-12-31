const { MongoClient } = require("mongodb");

const client = new MongoClient(process.env.MONGODB_URI);

let database;

const connectDB = async () => {
  try {
    await client.connect();
    database = client.db("GreenBasket");
    console.log("MongoDB Connected Successfully!");
  } catch (error) {
    console.error("MongoDB Connection Failed:", error.message);
    process.exit(1);
  }
};

const getDB = () => {
  if (!database) {
    throw new Error("Database is not connected.");
  }

  return database;
};

module.exports = { connectDB, getDB };
