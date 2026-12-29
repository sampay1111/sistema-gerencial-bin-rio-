
require("dotenv").config();

const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.disable("x-powered-by");
app.use(express.json({ limit: "12mb" }));

app.use("/src", express.static(path.join(__dirname, "../src")));
app.use(express.static(path.join(__dirname, "../public")));

app.get("/api/health", (_req, res) => {
  res.json({
    status: "online",
    service: "Sistema de Gestão"
  });
});

// Rota para abrir o sistema
app.use((req, res) => {
  res.sendFile(path.join(__dirname, "../public/index.html"));
});

app.listen(PORT, () => {
  console.log(`Sistema de Gestão rodando na porta ${PORT}`);
});
