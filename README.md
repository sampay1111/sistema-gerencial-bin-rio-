# PROJETO: Sistema de Pagamentos Instantâneos ("Pix Mexicano")
**Objetivo:** Criar uma camada de software ultrarrápida, simples e sem atritos para pagamentos no comércio informal, barracas e vendas locais no México, operando sobre a infraestrutura financeira existente (SPEI, cartões e redes de dinheiro físico).

---

## 1. CONTEXTO DO MERCADO (MÉXICO)
* **O Problema:** O México já possui transferência instantânea (SPEI), QR Code (CoDi) e chave por celular (DiMo), mas a adoção nas ruas é baixa devido a aplicativos bancários lentos, burocracia excessiva e alta parcela da população sem conta bancária (uso predominante de dinheiro vivo).
* **A Solução:** Um aplicativo/PWA focado em **velocidade extrema (padrão Pix)**, confirmação imediata anti-golpe e integração híbrida (aceita pagamento digital e depósito em dinheiro nas lojas de conveniência).

---

## 2. ESTRATÉGIA DE DESENVOLVIMENTO EM FASES

### Fase 1: MVP — Camada de Cobrança Inteligente (Sem Custódia / Sem Licença Bancária)
* **Foco:** Resolver a vida do vendedor/barraca imediatamente usando APIs de adquirentes locais já regulamentadas.
* **Provedores de API recomendados (México):** Mercado Pago MX, Stripe MX, Conekta ou Openpay.
* **Fluxo:** O sistema gera a cobrança via API -> O dinheiro cai direto na conta do vendedor no provedor -> Nosso sistema recebe o Webhook e faz a gestão visual e sonora.

### Fase 2: Escala — Carteira Digital Própria (BaaS - Banking as a Service)
* **Foco:** Transferências P2P (pessoa para pessoa) internas gratuitas e instantâneas.
* **Provedores de BaaS recomendados (México):** STP (Sistema de Transferencias y Pagos) ou Arcus by Mastercard.
* **Fluxo:** Geração de conta CLABE virtual (18 dígitos) única por usuário + recarga em dinheiro físico via rede Paynet/OXXO.

---

## 3. REQUISITOS FUNCIONAIS DO MVP (O QUE CODAR PRIMEIRO)

### Módulo A: Interface do Vendedor (PDV Rápido)
1. **Calculadora de Cobrança Rápida:** Tela inicial abre direto no teclado numérico para digitar o valor em Pesos Mexicanos (MXN) e gerar cobrança em 1 toque.
2. **Gerador de QR Code Dinâmico + Link WhatsApp:**
   * Gera QR Code na tela para o cliente escanear.
   * Botão "Enviar por WhatsApp" que gera um link curto de checkout leve (para clientes com internet móvel lenta).
3. **Confirmação Sonora (TTS - Text-to-Speech):**
   * Assim que o Webhook confirmar o pagamento (`status: approved`), o navegador/app dispara um áudio nativo em espanhol: *"Pago recibido de [VALOR] pesos"*. (Evita o golpe do comprovante falso na rua).
4. **Resumo de Caixa Diário:** Lista simples das vendas do dia, total acumulado e separação básica de entradas.

### Módulo B: Checkout do Cliente (Página Leve)
1. **Abertura sem necessidade de baixar app:** Ao ler o QR Code ou clicar no link do WhatsApp, abre uma página web ultraleve.
2. **Opções de Pagamento Híbridas:**
   * Transferência instantânea (SPEI / DiMo).
   * Cartão de Débito/Crédito (Apple Pay / Google Pay / Digitação rápida).
   * Voucher em Dinheiro (código de barras para pagar no caixa de lojas OXXO / 7-Eleven / Farmácias).

---

## 4. ARQUITETURA TÉCNICA SUGERIDA (STACK ÁGIL)
* **Frontend:** PWA (Progressive Web App) em HTML/CSS/JS moderno ou React/Next.js (funciona tanto no navegador quanto instalado na tela inicial do celular Android/iOS sem precisar passar pela Play Store/App Store no início).
* **Backend:** Node.js (Express ou Fastify) — ideal para lidar com rotas assíncronas e Webhooks em tempo real.
* **Banco de Dados:** PostgreSQL ou Firebase/Supabase (para atualização em tempo real na tela do vendedor via WebSockets/Realtime Database).
* **Comunicação em Tempo Real:** WebSockets (Socket.io) ou Server-Sent Events (SSE) para atualizar a tela do vendedor no milissegundo em que o Webhook do gateway de pagamento bater no servidor.

---

## 5. FLUXO DE DADOS (WEBHOOK -> TELA DO VENDEDOR)
1. Vendedor digita `150` (MXN) e clica em **Cobrar**.
2. Frontend envia `POST /api/cobranca` com `{ valor: 150, moeda: "MXN", vendedor_id: "123" }`.
3. Backend chama a API do Gateway (ex: Mercado Pago MX / Conekta) e retorna `{ qr_code_base64, link_pagamento, transacao_id }`.
4. Frontend exibe o QR Code e fica escutando o status da `transacao_id`.
5. Cliente realiza o pagamento.
6. Gateway envia um `POST /api/webhook` para o nosso Backend.
7. Backend valida a assinatura do Webhook, atualiza o banco de dados para `PAGO` e emite um evento via WebSocket para o Frontend do vendedor.
8. Frontend do vendedor muda a tela para verde e executa a síntese de voz (`window.speechSynthesis`) anunciando o pagamento.
