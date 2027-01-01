const { getDB } = require("../config/db");

// যেসব manager-এর product আছে, সেগুলোই store
const getStores = async (req, res) => {
  try {
    const db = getDB();
    const [managers, products] = await Promise.all([
      db
        .collection("user")
        .find(
          { role: "manager", isActive: { $ne: false } },
          { projection: { name: 1, storeName: 1, address: 1, image: 1 } },
        )
        .toArray(),
      db.collection("products").find({ isActive: { $ne: false } }).toArray(),
    ]);

    const stores = managers
      .map((m) => ({
        id: String(m._id),
        name: m.storeName || `${m.name}'s Store`,
        address: m.address || "",
        image: m.image || "",
        products: products.filter((p) => String(p.managerId) === String(m._id)),
      }))
      .filter((store) => store.products.length > 0);

    res.json({ stores });
  } catch (error) {
    console.error("Stores Error:", error);
    res.status(500).json({ message: "Failed to load stores." });
  }
};

module.exports = { getStores };
