```javascript
require("dotenv").config();

const express = require("express");
const path = require("path");

const app = express();

const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, "../public");
const SRC_DIR = path.join(__dirname, "../src");

// ======================================
// CONFIGURAÇÕES GERAIS
// ======================================

app.disable("x-powered-by");

app.use(express.json({
    limit: "12mb"
}));

app.use(express.urlencoded({
    extended: true,
    limit: "12mb"
}));

// ======================================
// CABEÇALHOS BÁSICOS DE SEGURANÇA
// ======================================

app.use((req, res, next) => {

    res.setHeader("X-Content-Type-Options", "nosniff");

    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    res.setHeader("X-Frame-Options", "SAMEORIGIN");

    next();

});

// ======================================
// ARQUIVOS DO PROJETO
// ======================================

// Disponibiliza arquivos da pasta SRC
app.use("/src", express.static(SRC_DIR));

// Disponibiliza HTML, CSS, JS e demais arquivos públicos
app.use(express.static(PUBLIC_DIR));

// ======================================
// VERIFICAÇÃO DO SERVIDOR
// ======================================

app.get("/api/health", (req, res) => {

    res.status(200).json({

        status: "online",

        service: "Sistema de Gestão",

        timestamp: new Date().toISOString()

    });

});

// ======================================
// ROTA PRINCIPAL
// ======================================

app.get("/", (req, res) => {

    res.sendFile(
        path.join(PUBLIC_DIR, "index.html")
    );

});

// ======================================
// ROTA PARA PÁGINAS NÃO ENCONTRADAS
// ======================================

app.use((req, res) => {

    res.status(404).json({

        status: "error",

        message: "Página ou recurso não encontrado."

    });

});

// ======================================
// TRATAMENTO DE ERROS
// ======================================

app.use((err, req, res, next) => {

    console.error("Erro no servidor:", err);

    if (res.headersSent) {
        return next(err);
    }

    res.status(err.status || 500).json({

        status: "error",

        message: "Ocorreu um erro interno no servidor."

    });

});

// ======================================
// INICIALIZAÇÃO
// ======================================

app.listen(PORT, () => {

    console.log("--------------------------------");

    console.log(" SISTEMA DE GESTÃO");

    console.log("--------------------------------");

    console.log(`Servidor ativo na porta ${PORT}`);

    console.log("Arquivos públicos disponíveis.");

    console.log("Supabase disponível em /src/supabase.js");

    console.log("--------------------------------");

});
```