require("dotenv").config();

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || JWT_SECRET.length < 64) {
  throw new Error(
    "Configuración insegura: JWT_SECRET no existe o es demasiado corta"
  );
}

module.exports = JWT_SECRET;
