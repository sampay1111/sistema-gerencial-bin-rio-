
require("dotenv").config();

const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "10mb" }));

// Arquivos públicos do sistema
app.use(express.static(path.join(__dirname, "../public")));

// Verificação do servidor
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    system: "Sistema de Gestão",
    database: "Supabase configurado separadamente"
  });
});

// Página principal
app.get("/", (req, res) => {
  res.sendFile(
    path.join(__dirname, "../public/index.html")
  );
});

// Tratamento de erros
app.use((err, req, res, next) => {
  console.error(err);

  res.status(500).json({
    error: "Erro interno do servidor."
  });
});

app.listen(PORT, () => {
  console.log(`Servidor iniciado na porta ${PORT}`);
});
