"use strict";

/* =========================================================
   CONFIGURAÇÃO E ESTADO
========================================================= */

const $ = id => document.getElementById(id);

let currentUser = null;
let currentPage = "home";
let photoData = "";
let toastTimer = null;
let authMode = "login";

let cachedData = {
  products: [],
  movements: [],
  contacts: []
};

let savingData = Promise.resolve();

// Contexto multiempresa
let currentWorkspace = null;
let workspaceMemberships = [];
let isPlatformSuperadmin = false;
let legacyMode = true;
let legacyPayload = { products: [], movements: [], contacts: [] };

async function stopQrScanner() {
  const scanner = window.activeWorkspaceQrScanner;

  if (!scanner) return;

  try {
    await scanner.stop();
  } catch (err) {
    console.warn("Câmera já estava parada:", err);
  }

  try {
    scanner.clear();
  } catch (err) {
    console.warn("Não foi possível limpar o leitor:", err);
  }

  window.activeWorkspaceQrScanner = null;
}


function showToast(message) {
  const toast = $("toast");
  if (!toast) {
    console.log(message);
    return;
  }

  toast.textContent = message;
  toast.classList.remove("hidden");

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
  }, 4000);
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");

  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function uid() {
  return "p_" + Date.now().toString(36) + "_" +
    Math.random().toString(36).slice(2, 9);
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function users() {
  return [];
}

function dataKey() {
  return currentUser?.id || "";
}

function getData() {
  return cachedData;
}

/* =========================================================
   CONEXÃO E DADOS DO SUPABASE
========================================================= */

function supabaseReady() {
  return Boolean(
    window.sb &&
    window.sb.auth &&
    typeof window.sb.from === "function"
  );
}

function emptyData() {
  return {
    products: [],
    movements: [],
    contacts: []
  };
}

function normalizeData(data) {
  const result = data && typeof data === "object"
    ? data
    : emptyData();

  return {
    products: Array.isArray(result.products) ? result.products : [],
    movements: Array.isArray(result.movements) ? result.movements : [],
    contacts: Array.isArray(result.contacts) ? result.contacts : []
  };
}

async function loadData() {
  if (!supabaseReady()) {
    throw new Error(
      "Supabase não foi inicializado. Confira public/config.js e src/supabase.js."
    );
  }

  if (!currentUser?.id) {
    throw new Error("Nenhum usuário autenticado para carregar os dados.");
  }

  // Preserva a cópia antiga sem migrar ou apagar dados.
  const { data: legacyRow, error: legacyError } = await window.sb
    .from("workspace_data")
    .select("payload")
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (legacyError) throw legacyError;
  legacyPayload = normalizeData(legacyRow?.payload);

  const superResult = await window.sb.rpc("is_platform_superadmin");
  isPlatformSuperadmin = !superResult.error && superResult.data === true;

  const { data: memberships, error: memberError } = await window.sb
    .from("workspace_members")
    .select("id, workspace_id, user_id, workspace_role, active, created_at")
    .eq("user_id", currentUser.id)
    .eq("active", true);

  if (memberError) throw memberError;

  const memberRows = memberships || [];
  let workspaces = [];

  if (isPlatformSuperadmin) {
    const { data, error } = await window.sb
      .from("workspaces")
      .select("id, name, status, created_by, created_at")
      .order("created_at", { ascending: false });
    if (error) throw error;
    workspaces = data || [];
  } else if (memberRows.length) {
    const ids = memberRows.map(m => m.workspace_id);
    const { data, error } = await window.sb
      .from("workspaces")
      .select("id, name, status, created_by, created_at")
      .in("id", ids)
      .eq("status", "active");
    if (error) throw error;
    workspaces = data || [];
  }

  workspaceMemberships = workspaces.map(w => {
    const membership = memberRows.find(m => m.workspace_id === w.id);
    return {
      ...w,
      workspace_role: membership?.workspace_role || (
        isPlatformSuperadmin ? "superadmin" : "employee"
      ),
      membership_id: membership?.id || null
    };
  });

  let savedWorkspaceId = null;
  try {
    savedWorkspaceId = localStorage.getItem("sistema_gestao_workspace_" + currentUser.id);
  } catch (_) {}

  currentWorkspace =
    workspaceMemberships.find(w => w.id === savedWorkspaceId) ||
    workspaceMemberships[0] ||
    null;

  legacyMode = !currentWorkspace;

  if (legacyMode) {
    cachedData = normalizeData(legacyPayload);
    return cachedData;
  }

  await loadWorkspaceData();
  return cachedData;
}

async function loadWorkspaceData() {
  if (!currentWorkspace?.id) throw new Error("Nenhuma empresa selecionada.");

  const workspaceId = currentWorkspace.id;

  const [productsResult, movementsResult] = await Promise.all([
    window.sb.from("workspace_products")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("name", { ascending: true }),

    window.sb.from("workspace_stock_movements")
      .select("id, workspace_id, product_id, actor_user_id, movement_type, quantity, balance_before, balance_after, notes, created_at, workspace_products(name)")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
  ]);

  if (productsResult.error) throw productsResult.error;
  if (movementsResult.error) throw movementsResult.error;

  const products = (productsResult.data || []).map(row => ({
    id: row.id,
    workspaceId: row.workspace_id,
    qrId: row.qr_id,
    name: row.name || "",
    code: row.code || "",
    description: row.description || "",
    expected: Number(row.expected_stock || 0),
    real: Number(row.real_stock || 0),
    min: Number(row.min_stock || 0),
    supplier: row.supplier || "",
    supplierPhone: row.supplier_phone || "",
    location: row.location || "",
    notes: row.notes || "",
    photo: row.photo || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));

  const productById = new Map(products.map(p => [p.id, p]));

  const movements = (movementsResult.data || []).map(row => {
    const created = new Date(row.created_at);
    const product = productById.get(row.product_id);

    return {
      id: row.id,
      productId: row.product_id,
      productName: product?.name || row.workspace_products?.name || "Produto",
      qty: Number(row.quantity || 0),
      direction: row.movement_type === "entrada" ? "+" : "-",
      requester: row.actor_user_id === currentUser.id
        ? (currentUser.name || "Você")
        : "Usuário " + String(row.actor_user_id || "").slice(0, 8),
      actorUserId: row.actor_user_id,
      note: row.notes || "",
      balanceBefore: Number(row.balance_before || 0),
      balanceAfter: Number(row.balance_after || 0),
      date: [
        created.getFullYear(),
        String(created.getMonth() + 1).padStart(2, "0"),
        String(created.getDate()).padStart(2, "0")
      ].join("-"),
      time: created.toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit"
      }),
      createdAt: row.created_at
    };
  });

  cachedData = {
    products,
    movements,
    contacts: Array.isArray(legacyPayload.contacts) ? legacyPayload.contacts : []
  };

  return cachedData;
}

function saveData(data) {
  cachedData = normalizeData(data);

  if (!currentUser?.id) return Promise.resolve(false);

  if (!supabaseReady()) {
    showToast("Supabase não está conectado. Os dados não foram salvos.");
    return Promise.reject(new Error("Supabase não está inicializado."));
  }

  // Em modo multiempresa, esta função grava somente os contatos pessoais.
  // Produtos e movimentos usam as tabelas compartilhadas da empresa.
  const payload = legacyMode
    ? JSON.parse(JSON.stringify(cachedData))
    : {
        products: Array.isArray(legacyPayload.products) ? legacyPayload.products : [],
        movements: Array.isArray(legacyPayload.movements) ? legacyPayload.movements : [],
        contacts: JSON.parse(JSON.stringify(cachedData.contacts))
      };

  savingData = savingData.catch(() => false).then(async () => {
    const { error } = await window.sb
      .from("workspace_data")
      .upsert({
        user_id: currentUser.id,
        payload,
        updated_at: new Date().toISOString()
      }, { onConflict: "user_id" });

    if (error) {
      console.error("Erro ao salvar no Supabase:", error);
      showToast("Erro ao salvar no banco: " + error.message);
      throw error;
    }

    legacyPayload = normalizeData(payload);
    return true;
  });

  return savingData;
}

function canManageWorkspace() {
  return legacyMode ||
    isPlatformSuperadmin ||
    currentWorkspace?.workspace_role === "admin";
}

function canMoveWorkspaceStock() {
  return legacyMode || Boolean(currentWorkspace?.membership_id);
}

function workspaceSwitcher() {
  if (legacyMode || workspaceMemberships.length <= 1) return "";
  return `
    <label class="small" style="display:flex;align-items:center;gap:7px">
      <span>Empresa:</span>
      <select aria-label="Selecionar empresa"
        onchange="switchWorkspace(this.value)"
        style="max-width:220px;padding:8px;border:1px solid var(--border);border-radius:8px">
        ${workspaceMemberships.map(w => `
          <option value="${esc(w.id)}" ${w.id === currentWorkspace?.id ? "selected" : ""}>
            ${esc(w.name)}
          </option>
        `).join("")}
      </select>
    </label>
  `;
}

async function switchWorkspace(workspaceId) {
  const selected = workspaceMemberships.find(w => w.id === workspaceId);
  if (!selected) return;

  currentWorkspace = selected;
  legacyMode = false;

  try {
    localStorage.setItem("sistema_gestao_workspace_" + currentUser.id, selected.id);
  } catch (_) {}

  try {
    await loadWorkspaceData();
    navigate(currentPage);
    showToast("Empresa alterada para " + selected.name + ".");
  } catch (err) {
    console.error(err);
    showToast("Não foi possível carregar os dados desta empresa: " + err.message);
  }
}

async function saveWorkspaceProduct(item, existingProduct) {
  if (!currentWorkspace?.id) {
    throw new Error("Selecione uma empresa antes de cadastrar produtos.");
  }
  if (!canManageWorkspace()) {
    throw new Error("Somente o administrador da empresa pode gerenciar produtos.");
  }

  const row = {
    workspace_id: currentWorkspace.id,
    name: item.name,
    code: item.code || null,
    description: item.description || null,
    expected_stock: Number(item.expected || 0),
    min_stock: Number(item.min || 0),
    supplier: item.supplier || null,
    supplier_phone: item.supplierPhone || null,
    location: item.location || null,
    notes: item.notes || null,
    photo: item.photo || null,
    updated_at: new Date().toISOString()
  };

  if (existingProduct) {
    const { data, error } = await window.sb
      .from("workspace_products")
      .update(row)
      .eq("id", existingProduct.id)
      .eq("workspace_id", currentWorkspace.id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  row.created_by = currentUser.id;
  row.real_stock = Number(item.real || 0);

  const { data, error } = await window.sb
    .from("workspace_products")
    .insert(row)
    .select("*")
    .single();

  if (error) throw error;
  return data;
}

/* =========================================================
   LOGIN E CADASTRO
========================================================= */

function setAuthMode(mode) {
  authMode = mode;

  $("loginTab").classList.toggle("active", mode === "login");
  $("registerTab").classList.toggle("active", mode === "register");

  $("authNameWrap").classList.toggle("hidden", mode !== "register");
  $("systemSetupFields").classList.toggle("hidden", mode !== "register");
  $("authConfirmWrap").classList.toggle("hidden", mode !== "register");

  $("authName").required = mode === "register";
  $("authConfirm").required = mode === "register";

  $("authPassword").autocomplete =
    mode === "register" ? "new-password" : "current-password";

  $("authSubmit").textContent =
    mode === "register"
      ? "Criar minha conta"
      : "Entrar no sistema";
}

async function handleAuthSubmit(e) {
  e.preventDefault();

  const email = $("authEmail").value.trim().toLowerCase();
  const password = $("authPassword").value;
  const submit = $("authSubmit");

  if (!email || !password) {
    showToast("Informe seu e-mail e sua senha.");
    return;
  }

  if (!supabaseReady()) {
    showToast(
      "Supabase não inicializado. Confira os arquivos de configuração."
    );
    console.error("window.sb não está disponível.");
    return;
  }

  submit.disabled = true;

  const originalText = submit.textContent;
  submit.textContent = "Aguarde...";

  try {
    if (authMode === "register") {
      const name = $("authName").value.trim();

      if (!name) {
        showToast("Informe seu nome.");
        return;
      }

      if (password.length < 6) {
        showToast("A senha precisa ter pelo menos 6 caracteres.");
        return;
      }

      if (password !== $("authConfirm").value) {
        showToast("As senhas não são iguais.");
        return;
      }

      const purpose =
        $("systemPurpose").value || "almoxarifado";

      const systemName =
        $("customSystemName").value.trim();

      let signupResult;

      try {
        signupResult = await window.sb.auth.signUp({
          email,
          password,
          options: {
            data: {
              name,
              purpose,
              systemName
            }
          }
        });
      } catch (networkError) {
        console.error("Falha de conexão no cadastro:", networkError);

        showToast(
          "Falha na conexão durante o cadastro: " +
          (networkError.message || "Failed to fetch")
        );

        return;
      }

      const { data, error } = signupResult;

      if (error) {
        console.error("Erro retornado pelo Supabase:", error);

        showToast("Erro no cadastro: " + error.message);
        return;
      }

      if (!data?.user) {
        showToast(
          "O Supabase não retornou os dados da conta. Tente novamente."
        );
        return;
      }

      if (!data.session) {
        showToast(
          "Conta criada! Confira seu e-mail para confirmar o cadastro e depois entre."
        );

        $("authPassword").value = "";
        $("authConfirm").value = "";

        setAuthMode("login");
        return;
      }

      currentUser = {
        id: data.user.id,
        name,
        purpose,
        systemName,
        email: data.user.email
      };

      try {
        await loadData();
      } catch (loadError) {
        console.error(
          "Conta criada, mas houve erro ao carregar os dados:",
          loadError
        );

        showToast(
          "Conta criada, mas não foi possível carregar os dados: " +
          loadError.message
        );

        return;
      }

      enterApp();
      showToast("Conta criada com sucesso!");
      return;
    }

    /* LOGIN */

    let loginResult;

    try {
      loginResult = await window.sb.auth.signInWithPassword({
        email,
        password
      });
    } catch (networkError) {
      console.error("Falha de conexão no login:", networkError);

      showToast(
        "Falha na conexão durante o login: " +
        (networkError.message || "Failed to fetch")
      );

      return;
    }

    const { data, error } = loginResult;

    if (error) {
      console.error("Erro no login:", error);
      showToast("Erro ao entrar: " + error.message);
      return;
    }

    if (!data?.user) {
      showToast("Não foi possível identificar sua conta.");
      return;
    }

    const u = data.user;
    const meta = u.user_metadata || {};

    currentUser = {
      id: u.id,
      name: meta.name || email.split("@")[0],
      purpose: meta.purpose || "almoxarifado",
      systemName: meta.systemName || "",
      email: u.email
    };

    try {
      await loadData();
    } catch (loadError) {
      console.error("Erro ao carregar dados da conta:", loadError);

      showToast(
        "Login realizado, mas houve erro ao carregar os dados: " +
        loadError.message
      );

      return;
    }

    enterApp();
    showToast("Login realizado com sucesso!");

  } catch (err) {
    console.error("Erro inesperado na autenticação:", err);

    showToast(
      err.message || "Não foi possível autenticar."
    );

  } finally {
    submit.disabled = false;
    submit.textContent = originalText;
  }
}

$("authForm").addEventListener("submit", handleAuthSubmit);

/* =========================================================
   SAIR E PERFIL
========================================================= */

async function logout() {
  try {
    if (supabaseReady()) {
      const { error } = await window.sb.auth.signOut();

      if (error) {
        console.error("Erro ao sair:", error);
      }
    }
  } catch (err) {
    console.error("Falha ao encerrar sessão:", err);
  }

  currentUser = null;
  currentWorkspace = null;
  workspaceMemberships = [];
  isPlatformSuperadmin = false;
  legacyMode = true;
  legacyPayload = emptyData();
  cachedData = emptyData();

  $("app").classList.add("hidden");
  $("authScreen").classList.remove("hidden");

  $("authForm").reset();
  setAuthMode("login");
  toggleMenu(false);
}

function systemTitle(user = currentUser) {
  if (!user) return "Sistema de Gestão";

  const custom = String(user.systemName || "").trim();

  if (custom) return custom;

  const names = {
    almoxarifado: "Sistema de Almoxarifado",
    estoque: "Sistema de Controle de Estoque",
    loja: "Sistema de Gestão de Loja",
    producao: "Sistema de Gestão da Produção"
  };

  return names[user.purpose] || "Sistema de Gestão";
}

function applySystemBrand() {
  const title = systemTitle();

  document.title = title;

  const authBrand = $("authBrand");
  if (authBrand) authBrand.textContent = "▦ " + title;

  const topBrand = $("topBrand");
  if (topBrand) topBrand.textContent = "▦ " + title;
}

async function saveUserProfile(purpose, systemName) {
  if (!currentUser) return;

  currentUser.purpose = purpose || "almoxarifado";
  currentUser.systemName = String(systemName || "").trim();

  const { error } = await window.sb.auth.updateUser({
    data: {
      name: currentUser.name,
      purpose: currentUser.purpose,
      systemName: currentUser.systemName
    }
  });

  if (error) {
    showToast(error.message);
    throw error;
  }

  applySystemBrand();
}

function showSystemSetup() {
  const purpose = currentUser.purpose || "almoxarifado";
  const name = currentUser.systemName || "";

  $("modalRoot").innerHTML = `
    <div class="modal-backdrop" role="presentation">
      <div class="modal" role="dialog" aria-modal="true"
        aria-labelledby="systemSetupTitle">

        <h2 id="systemSetupTitle">Vamos configurar seu sistema</h2>

        <p class="muted">
          Escolha a finalidade para personalizar o nome que aparece na página inicial.
        </p>

        <form id="systemSetupForm">
          <div class="field">
            <label for="firstPurpose">Para que você vai usar?</label>

            <select id="firstPurpose">
              <option value="almoxarifado">Sistema de Almoxarifado</option>
              <option value="estoque">Sistema de Controle de Estoque</option>
              <option value="loja">Sistema de Gestão de Loja</option>
              <option value="producao">Sistema de Gestão da Produção</option>
            </select>
          </div>

          <div class="field" style="margin-top:12px">
            <label for="firstSystemName">Nome do sistema (opcional)</label>

            <input id="firstSystemName" maxlength="60"
              placeholder="Ex.: Gestão da Minha Loja"
              value="${esc(name)}">
          </div>

          <div class="form-actions" style="margin-top:18px">
            <button class="btn btn-primary" type="submit">
              Salvar e continuar
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  $("firstPurpose").value = purpose;

  $("systemSetupForm").addEventListener("submit", async e => {
    e.preventDefault();

    try {
      await saveUserProfile(
        $("firstPurpose").value,
        $("firstSystemName").value
      );

      $("modalRoot").innerHTML = "";
      navigate("home");
      showToast("Sistema personalizado!");

    } catch (err) {
      console.error(err);
      showToast("Não foi possível salvar a personalização.");
    }
  });
}

function enterApp() {
  $("authScreen").classList.add("hidden");
  $("app").classList.remove("hidden");

  $("userNameTop").textContent = currentUser.name;
  $("userAvatar").textContent =
    currentUser.name.charAt(0).toUpperCase();

  applySystemBrand();

  const addNav = document.querySelector('.nav-btn[data-page="add"]');
  if (addNav) addNav.classList.toggle("hidden", !canManageWorkspace());

  navigate("home");

  if (!currentUser.purpose) {
    showSystemSetup();
  }
}

async function restoreSession() {
  if (!supabaseReady()) {
    console.error(
      "Supabase não está disponível. Verifique a ordem dos scripts no HTML."
    );

    showToast("Não foi possível conectar ao serviço de autenticação.");
    return;
  }

  try {
    const { data, error } = await window.sb.auth.getSession();

    if (error) {
      console.error("Erro ao restaurar sessão:", error);
      showToast("Não foi possível verificar sua sessão.");
      return;
    }

    const u = data.session?.user;

    if (!u) return;

    const meta = u.user_metadata || {};

    currentUser = {
      id: u.id,
      name: meta.name || u.email.split("@")[0],
      purpose: meta.purpose || "almoxarifado",
      systemName: meta.systemName || "",
      email: u.email
    };

    await loadData();
    enterApp();

  } catch (err) {
    console.error("Erro ao restaurar a conta:", err);
    showToast("Não foi possível carregar os dados da sua conta.");
  }
}

/* =========================================================
   MENU E NAVEGAÇÃO
========================================================= */

function toggleMenu(force) {
  const side = $("sidebar");
  const mobile = matchMedia("(max-width:700px)").matches;

  if (typeof force === "boolean") {
    side.classList.toggle("closed", !force);
  } else {
    side.classList.toggle("closed");
  }

  $("mobileOverlay").classList.toggle(
    "show",
    mobile && !side.classList.contains("closed")
  );
}

function navigate(page) {
  if (page === "add" && !canManageWorkspace()) {
    showToast("Somente o administrador pode cadastrar ou editar produtos.");
    return;
  }

  currentPage = page;

  document.querySelectorAll(".nav-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.page === page);
  });

  const views = {
    home: renderHome,
    products: () => renderProducts(),
    search: renderSearch,
    stock: renderStock,
    daily: renderDaily,
    contacts: renderContacts,
    reports: renderReports,
    account: renderAccount,
    backup: renderBackup,
    scanner: renderScanner
  };

  if (page === "add") {
    renderProductForm(null);
  } else {
    (views[page] || renderHome)();
  }

  if (matchMedia("(max-width:700px)").matches) {
    toggleMenu(false);
  }

  window.scrollTo({
    top: 0,
    behavior: "smooth"
  });
}

function newProductPage() {
  if (!canManageWorkspace()) {
    showToast("Somente o administrador pode cadastrar produtos.");
    return;
  }
  photoData = "";
  navigate("add");
}

function pageHead(title, subtitle, action = "") {
  return `
    <div class="page-head">
      <div>
        <h1>${title}</h1>
        <p>${subtitle}</p>
        ${!legacyMode && currentWorkspace ? `<p class="small muted">Empresa: <strong>${esc(currentWorkspace.name)}</strong> · Perfil: ${esc(currentWorkspace.workspace_role === "admin" ? "Administrador" : currentWorkspace.workspace_role === "superadmin" ? "Superadministrador" : "Funcionário")}</p>` : ""}
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        ${workspaceSwitcher()}
        ${action}
      </div>
    </div>
  `;
}

function productStatus(p) {
  const n = Number(p.real || 0);
  const m = Number(p.min || 0);

  if (n <= 0) {
    return { label: "Sem estoque", cls: "out" };
  }

  if (n <= m) {
    return { label: "Estoque baixo", cls: "low" };
  }

  return { label: "Disponível", cls: "" };
}

/* =========================================================
   CATÁLOGO VISUAL
========================================================= */

function productCard(p) {
  return `
    <article class="product-card">

      <div class="visual-image"
        onclick="showProduct('${esc(p.id)}')"
        role="button"
        tabindex="0"
        aria-label="Ver detalhes de ${esc(p.name)}"
        onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();showProduct('${esc(p.id)}')}">

        ${
          p.photo
            ? `<img src="${esc(p.photo)}" alt="${esc(p.name)}" loading="lazy">`
            : `<div class="visual-placeholder">▦</div>`
        }
      </div>

      <div class="visual-caption"
        onclick="showProduct('${esc(p.id)}')">
        <h3>${esc(p.name)}</h3>
      </div>

    </article>
  `;
}

function renderHome() {
  const list = getData().products;

  const units = list.reduce(
    (s, p) => s + Number(p.real || 0),
    0
  );

  const low = list.filter(
    p => Number(p.real || 0) <= Number(p.min || 0)
  ).length;

  const diff = list.filter(
    p => Number(p.expected || 0) !== Number(p.real || 0)
  ).length;

  $("main").innerHTML = `
    ${pageHead(
      systemTitle(),
      homeSubtitle(),
      `<div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" onclick="navigate('scanner')">▦ Escâner / etiquetas</button>
        ${canManageWorkspace() ? `<button class="btn btn-primary" onclick="newProductPage()">＋ Cadastrar produto</button>` : ""}
      </div>`
    )}

    <div class="grid">

      <div class="card stat">
        <div class="stat-icon">▦</div>
        <div>
          <span>Produtos cadastrados</span>
          <strong>${list.length}</strong>
        </div>
      </div>

      <div class="card stat">
        <div class="stat-icon">▤</div>
        <div>
          <span>Unidades em estoque</span>
          <strong>${units}</strong>
        </div>
      </div>

      <div class="card stat">
        <div class="stat-icon">⚠</div>
        <div>
          <span>Estoque baixo</span>
          <strong>${low}</strong>
        </div>
      </div>

      <div class="card stat">
        <div class="stat-icon">⇄</div>
        <div>
          <span>Divergências</span>
          <strong>${diff}</strong>
        </div>
      </div>

    </div>

    ${
      low
        ? `
          <div class="card" style="margin-bottom:18px;border-color:#f2d7a9">
            <div class="section-title">
              <h2>⚠ Atenção: estoque baixo</h2>
              <button class="btn btn-small" onclick="navigate('daily')">
                Abrir lista do dia
              </button>
            </div>

            ${
              list
                .filter(p => Number(p.real || 0) <= Number(p.min || 0))
                .map(p => `
                  <div class="stock-alert ${Number(p.real || 0) <= 0 ? "out" : ""}">
                    <span>⚠</span>
                    <div>
                      <strong>${esc(p.name)}</strong><br>
                      Saldo atual: <b>${Number(p.real || 0)}</b>
                      · Limite mínimo: ${Number(p.min || 0)}
                      ${
                        Number(p.real || 0) <= 0
                          ? " · SEM ESTOQUE"
                          : " · Reposição recomendada"
                      }
                    </div>
                  </div>
                `).join("")
            }
          </div>
        `
        : ""
    }

    <div class="card">
      <div class="section-title">
        <h2>Catálogo de produtos</h2>
        <button class="btn btn-small" onclick="navigate('products')">
          Ver catálogo
        </button>
      </div>

      ${
        list.length
          ? `<div class="product-grid">${list.slice(0, 8).map(productCard).join("")}</div>`
          : `
            <div class="empty">
              <div class="big">▦</div>
              <strong>Nenhum produto cadastrado</strong>
              <p>Cadastre o primeiro produto para montar sua vitrine.</p>
              <button class="btn btn-primary" onclick="newProductPage()">
                Cadastrar produto
              </button>
            </div>
          `
      }
    </div>

    <footer>${esc(systemTitle())} · Gestão online</footer>
  `;
}

function homeSubtitle() {
  const labels = {
    almoxarifado: "Resumo do seu almoxarifado.",
    estoque: "Resumo do controle de estoque.",
    loja: "Resumo da gestão da sua loja.",
    producao: "Visão geral dos materiais e da produção."
  };

  return labels[currentUser?.purpose] ||
    "Organize seus produtos, operações e contatos.";
}

function renderProducts(filter = "") {
  const all = getData().products;
  const q = filter.trim().toLowerCase();

  const list = all.filter(p =>
    [p.name, p.code, p.description, p.supplier, p.supplierPhone]
      .some(v => String(v || "").toLowerCase().includes(q))
  );

  $("main").innerHTML = `
    ${pageHead(
      "Produtos",
      "Catálogo visual: toque em uma foto para ver os detalhes.",
      `<div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" onclick="navigate('scanner')">▦ Escâner / etiquetas</button>
        ${canManageWorkspace() ? `<button class="btn btn-primary" onclick="newProductPage()">＋ Cadastrar produto</button>` : ""}
      </div>`
    )}

    <div class="toolbar">
      <input id="productFilter"
        placeholder="Pesquisar por nome, código ou descrição..."
        value="${esc(filter)}">

      <button class="btn btn-primary"
        onclick="renderProducts($('productFilter').value)">
        Pesquisar
      </button>

      <button class="btn" onclick="renderProducts()">
        Limpar
      </button>
    </div>

    ${
      list.length
        ? `<div class="product-grid">${list.map(productCard).join("")}</div>`
        : `
          <div class="card empty">
            <div class="big">⌕</div>
            <strong>${all.length ? "Nenhum produto encontrado" : "Seu catálogo está vazio"}</strong>
            <p>${all.length ? "Tente outro termo." : "Cadastre um produto para começar."}</p>
            ${
              all.length
                ? ""
                : `<button class="btn btn-primary" onclick="newProductPage()">Cadastrar produto</button>`
            }
          </div>
        `
    }

    <footer>${list.length} produto(s) exibido(s)</footer>
  `;

  $("productFilter").addEventListener("keydown", e => {
    if (e.key === "Enter") {
      renderProducts($("productFilter").value);
    }
  });
}

/* =========================================================
   PESQUISA
========================================================= */

function renderSearch() {
  $("main").innerHTML = `
    ${pageHead(
      "Pesquisar produtos",
      "Digite o nome ou parte do nome para localizar produtos."
    )}

    <div class="card" style="margin-bottom:18px">
      <label for="searchInput">Nome, código ou descrição</label>

      <div class="toolbar" style="margin:0">
        <input id="searchInput"
          placeholder="Ex.: fita isolante, caixa, parafuso...">

        <button class="btn btn-primary" onclick="runSearch()">
          Pesquisar
        </button>

        <button class="btn"
          onclick="$('searchInput').value='';runSearch()">
          Limpar
        </button>
      </div>
    </div>

    <div id="searchResults"></div>
  `;

  $("searchInput").addEventListener("input", runSearch);

  $("searchInput").addEventListener("keydown", e => {
    if (e.key === "Enter") runSearch();
  });

  runSearch();
}

function runSearch() {
  const box = $("searchResults");
  if (!box) return;

  const q = $("searchInput").value.trim().toLowerCase();

  if (!q) {
    box.innerHTML = `
      <div class="card empty">
        <div class="big">⌕</div>
        <strong>Pesquise um produto</strong>
        <p>Os resultados aparecerão aqui em formato de catálogo visual.</p>
      </div>
    `;
    return;
  }

  const list = getData().products.filter(p =>
    [p.name, p.code, p.description, p.supplier, p.supplierPhone]
      .some(v => String(v || "").toLowerCase().includes(q))
  );

  box.innerHTML = list.length
    ? `
      <p class="muted small">${list.length} resultado(s) encontrado(s)</p>
      <div class="product-grid">${list.map(productCard).join("")}</div>
    `
    : `
      <div class="card empty">
        <div class="big">⌕</div>
        <strong>Nenhum produto encontrado</strong>
        <p>Tente outro nome, código ou descrição.</p>
      </div>
    `;
}

/* =========================================================
   FORMULÁRIO DE PRODUTO
========================================================= */

function renderProductForm(product) {
  const p = product || {
    name: "",
    code: "",
    description: "",
    expected: 0,
    real: 0,
    min: 0,
    supplier: "",
    supplierPhone: "",
    location: "",
    notes: "",
    photo: ""
  };

  photoData = p.photo || "";

  $("main").innerHTML = `
    ${pageHead(
      product ? "Editar produto" : "Cadastro rápido",
      product
        ? "Altere só o que precisar."
        : "Cadastre em poucos segundos. O restante é opcional."
    )}

    <form id="productForm" class="card quick-product-form">

      <div class="quick-add-head">
        <div>
          <div class="small muted">PASSO 1</div>
          <h2 style="margin:4px 0">Qual é o material?</h2>
          <p class="muted small" style="margin:0">
            Digite, fale o nome ou tire uma foto.
          </p>
        </div>
        <div class="quick-add-icon">▦</div>
      </div>

      <div class="field">
        <label for="pName">Nome do produto *</label>

        <div class="voice-name-row">
          <input id="pName" required maxlength="120"
            value="${esc(p.name)}"
            placeholder="Ex.: Fita isolante, bucha 6 mm">

          <button type="button" class="btn" id="voiceNameBtn"
            onclick="dictateProductName()">
            🎙 Falar
          </button>
        </div>

        <div id="voiceStatus" class="small muted" aria-live="polite">
          Você também pode tocar em “Falar” e dizer:
          “fita isolante, cadastrar”.
        </div>
      </div>

      <div class="field" style="margin-top:16px">
        <label>Foto do material</label>

        <div class="photo-actions">
          <label class="btn photo-pick" for="pPhoto">
            📷 Tirar foto / escolher imagem
          </label>

          <button type="button" class="btn" id="removePhoto">
            Remover foto
          </button>
        </div>

        <input id="pPhoto" type="file" accept="image/*"
          capture="environment" class="hidden">

        <div class="small muted" style="margin-top:7px">
          No telefone, o botão pode abrir a câmera.
          Em alguns navegadores, aparece a opção de escolher uma imagem.
        </div>

        <img id="photoPreview" class="preview ${photoData ? "" : "hidden"}"
          src="${photoData ? esc(photoData) : ""}"
          alt="Prévia da foto">
      </div>

      <div class="quick-stock-row">
        <div class="field">
          <label for="pReal">Quantidade inicial *</label>
          <input id="pReal" type="number" min="0" step="1"
            inputmode="numeric" required
            ${!legacyMode && product ? "disabled" : ""}
            value="${Number(p.real || 0)}" placeholder="0">
          ${!legacyMode && product ? `<small class="muted">O saldo compartilhado é alterado pela agenda de entradas e saídas.</small>` : ""}
        </div>

        <div class="field">
          <label for="pMin">Avisar quando chegar a</label>
          <input id="pMin" type="number" min="0" step="1"
            inputmode="numeric"
            value="${Number(p.min || 0)}" placeholder="0">
        </div>
      </div>

      <details class="optional-fields">
        <summary>Mais detalhes (opcional)</summary>

        <div class="form-grid" style="margin-top:14px">

          <div class="field">
            <label for="pCode">Código / referência</label>
            <input id="pCode" maxlength="60"
              value="${esc(p.code)}" placeholder="Ex.: MAT-001">
          </div>

          <div class="field">
            <label for="pLocation">Localização</label>
            <input id="pLocation" maxlength="120"
              value="${esc(p.location)}" placeholder="Ex.: Prateleira A3">
          </div>

          <div class="field">
            <label for="pSupplier">Fornecedor</label>
            <input id="pSupplier" maxlength="150"
              value="${esc(p.supplier)}" placeholder="Nome do fornecedor">
          </div>

          <div class="field">
            <label for="pPhone">Telefone / WhatsApp</label>
            <input id="pPhone" type="tel" maxlength="40"
              value="${esc(p.supplierPhone)}" placeholder="DDD + número">
          </div>

          <div class="field full">
            <label for="pDescription">Descrição</label>
            <textarea id="pDescription" maxlength="2000"
              placeholder="Detalhes e especificações">${esc(p.description)}</textarea>
          </div>

          <div class="field full">
            <label for="pNotes">Observações internas</label>
            <textarea id="pNotes" maxlength="2000"
              placeholder="Observações adicionais">${esc(p.notes)}</textarea>
          </div>

        </div>
      </details>

      <div class="form-actions">
        <button class="btn btn-primary btn-block" type="submit">
          ✓ ${product ? "Salvar alterações" : "Cadastrar produto"}
        </button>

        <button class="btn btn-block" type="button"
          onclick="navigate('products')">
          Cancelar
        </button>
      </div>

    </form>
  `;

  $("pPhoto").addEventListener("change", handlePhoto);

  $("removePhoto").addEventListener("click", () => {
    photoData = "";
    $("photoPreview").src = "";
    $("photoPreview").classList.add("hidden");
    $("pPhoto").value = "";
  });

  $("productForm").addEventListener("submit", async e => {
    e.preventDefault();

    const name = $("pName").value.trim();
    const code = $("pCode")?.value.trim() || "";
    const data = getData();

    if (!name) {
      showToast("Informe o nome do produto.");
      return;
    }

    if (
      code &&
      data.products.some(x =>
        String(x.code || "").toLowerCase() === code.toLowerCase() &&
        x.id !== (product && product.id)
      )
    ) {
      showToast("Já existe um produto com esse código.");
      return;
    }

    const real = Number($("pReal").value);
    const min = Number($("pMin").value || 0);

    if (![real, min].every(n => Number.isInteger(n) && n >= 0)) {
      showToast("As quantidades devem ser números inteiros não negativos.");
      return;
    }

    const expected = product ? Number(product.expected || 0) : real;

    const item = {
      id: product ? p.id : uid(),
      name,
      code,
      description: $("pDescription")?.value.trim() || "",
      expected,
      real,
      min,
      supplier: $("pSupplier")?.value.trim() || "",
      supplierPhone: $("pPhone")?.value.trim() || "",
      location: $("pLocation")?.value.trim() || "",
      notes: $("pNotes")?.value.trim() || "",
      photo: photoData,
      createdAt: product ? p.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    try {
      if (!legacyMode) {
        await saveWorkspaceProduct(item, product);
        await loadWorkspaceData();
      } else {
        const idx = data.products.findIndex(x => x.id === item.id);
        if (idx >= 0) data.products[idx] = item;
        else data.products.unshift(item);
        await saveData(data);
      }

      photoData = "";
      navigate("products");

      showToast(
        product
          ? "Produto atualizado."
          : "Produto cadastrado."
      );

    } catch (err) {
      console.error(err);
      showToast("Não foi possível salvar o produto no banco.");
    }
  });
}

function dictateProductName() {
  const Speech =
    window.SpeechRecognition ||
    window.webkitSpeechRecognition;

  if (!Speech) {
    showToast(
      "Ditado por voz não é compatível com este navegador. Digite o nome normalmente."
    );
    return;
  }

  const rec = new Speech();

  rec.lang = "pt-BR";
  rec.interimResults = false;
  rec.maxAlternatives = 1;

  const btn = $("voiceNameBtn");
  const status = $("voiceStatus");

  btn.disabled = true;
  btn.textContent = "🎙 Ouvindo…";

  status.textContent =
    "Pode falar o nome do produto. Para cadastrar por voz, termine dizendo ‘cadastrar’.";

  rec.onresult = e => {
    let said = e.results[0][0].transcript.trim();

    const doSave = /\bcadastrar\b/i.test(said);

    said = said
      .replace(/\bcadastrar\b/ig, "")
      .replace(/\bproduto\b/ig, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[,.!?]+$/g, "");

    if (said) {
      $("pName").value = said;
    }

    status.textContent = said
      ? `Entendi: ${said}`
      : "Não consegui entender o nome.";

    if (doSave && said) {
      const form = $("productForm");

      if (form.requestSubmit) {
        form.requestSubmit();
      } else {
        form.dispatchEvent(
          new Event("submit", {
            bubbles: true,
            cancelable: true
          })
        );
      }
    }
  };

  rec.onerror = () => {
    status.textContent =
      "Não consegui ouvir. Confira a permissão do microfone ou digite o nome.";
  };

  rec.onend = () => {
    btn.disabled = false;
    btn.textContent = "🎙 Falar";
  };

  try {
    rec.start();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "🎙 Falar";
    showToast("Não foi possível iniciar o microfone.");
  }
}

function handlePhoto(e) {
  const file = e.target.files && e.target.files[0];

  if (!file) return;

  if (!file.type.startsWith("image/")) {
    showToast("Selecione uma imagem.");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    showToast("A imagem deve ter até 5 MB.");
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    const img = new Image();

    img.onload = () => {
      const scale = Math.min(
        1,
        1000 / Math.max(img.width, img.height)
      );

      const canvas = document.createElement("canvas");

      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));

      canvas.getContext("2d").drawImage(
        img,
        0,
        0,
        canvas.width,
        canvas.height
      );

      photoData = canvas.toDataURL("image/jpeg", 0.82);

      $("photoPreview").src = photoData;
      $("photoPreview").classList.remove("hidden");
    };

    img.onerror = () => {
      showToast("Não foi possível abrir a imagem.");
    };

    img.src = reader.result;
  };

  reader.onerror = () => {
    showToast("Erro ao ler imagem.");
  };

  reader.readAsDataURL(file);
}

function editProduct(id) {
  const p = getData().products.find(x => x.id === id);

  if (!p) {
    showToast("Produto não encontrado.");
    return;
  }

  currentPage = "add";

  document.querySelectorAll(".nav-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.page === "add");
  });

  renderProductForm(p);

  window.scrollTo({
    top: 0,
    behavior: "smooth"
  });
}

/* =========================================================
   DETALHES DO PRODUTO
========================================================= */

function detail(label, value) {
  return `
    <div class="detail">
      <span>${esc(label)}</span>
      <strong>${esc(value === 0 ? 0 : (value || "—"))}</strong>
    </div>
  `;
}

function closeModal() {
  $("modalRoot").innerHTML = "";
}

function showProduct(id) {
  const p = getData().products.find(x => x.id === id);

  if (!p) {
    showToast("Produto não encontrado.");
    return;
  }

  const status = productStatus(p);
  const diff = Number(p.real || 0) - Number(p.expected || 0);

  $("modalRoot").innerHTML = `
    <div class="modal-backdrop"
      onclick="if(event.target===this)closeModal()">

      <section class="modal" role="dialog"
        aria-modal="true" aria-label="Detalhes do produto">

        <div class="modal-head">
          <h2 style="margin:0">Detalhes do produto</h2>
          <button class="btn" onclick="closeModal()" aria-label="Fechar">
            ✕
          </button>
        </div>

        ${
          p.photo
            ? `<img class="modal-image" src="${esc(p.photo)}" alt="${esc(p.name)}">`
            : `<div class="visual-placeholder" style="height:150px;margin:12px 0">▦</div>`
        }

        <h2>${esc(p.name)}</h2>

        <p>
          <span class="pill ${status.cls}">${status.label}</span>
        </p>

        <div class="detail-grid">
          ${detail("Código / referência", p.code)}
          ${detail("Descrição", p.description)}
          ${detail("Quantidade registrada", p.expected)}
          ${detail("Contagem física", p.real)}
          ${detail(
            "Diferença (físico − registrado)",
            diff > 0 ? "+" + diff : String(diff)
          )}
          ${detail("Quantidade mínima", p.min)}
          ${detail("Fornecedor", p.supplier)}
          ${detail("Telefone do fornecedor", p.supplierPhone)}
          ${detail("Localização", p.location)}
          ${detail("Observações", p.notes)}
          ${detail("Identificador QR", p.qrId || p.id)}
        </div>

        <div class="form-actions">
          <button class="btn" onclick="printProductLabel('${esc(p.id)}')">
            Imprimir etiqueta QR
          </button>
          ${canManageWorkspace() ? `
            <button class="btn btn-primary"
              onclick="closeModal();editProduct('${esc(p.id)}')">
              Editar produto
            </button>
            <button class="btn btn-danger"
              onclick="deleteProduct('${esc(p.id)}')">
              Excluir produto
            </button>
          ` : ""}
          <button class="btn" onclick="closeModal()">Fechar</button>
        </div>

      </section>
    </div>
  `;
}

async function deleteProduct(id) {
  if (!confirm("Deseja excluir este produto?")) return;

  const data = getData();

  try {
    if (!legacyMode) {
      if (!canManageWorkspace()) {
        showToast("Somente o administrador pode excluir produtos.");
        return;
      }
      const { error } = await window.sb
        .from("workspace_products")
        .delete()
        .eq("id", id)
        .eq("workspace_id", currentWorkspace.id);
      if (error) throw error;
      await loadWorkspaceData();
    } else {
      data.products = data.products.filter(p => p.id !== id);
      await saveData(data);
    }

    closeModal();

    navigate(
      currentPage === "search" ? "search" : "products"
    );

    showToast("Produto excluído.");

  } catch (err) {
    console.error(err);
    showToast("Não foi possível excluir o produto.");
  }
}

/* =========================================================
   ESCÂNER E IMPRESSÃO DE ETIQUETAS QR
========================================================= */

function loadExternalScript(src, globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);

  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-external="${src}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(window[globalName]), { once: true });
      existing.addEventListener("error", reject, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.external = src;
    script.onload = () => window[globalName]
      ? resolve(window[globalName])
      : reject(new Error("Biblioteca não carregou corretamente."));
    script.onerror = () => reject(new Error("Não foi possível carregar a biblioteca do escâner."));
    document.head.appendChild(script);
  });
}



    

    
async function renderScanner() {
  $("main").innerHTML = `
    <section class="scanner-fullscreen">

      <header class="scanner-header">
        <button class="scanner-back"
          onclick="stopQrScanner();navigate('products')">
          ← Voltar
        </button>

        <div>
          <h2>Escâner de produtos</h2>
          <p>Centralize o QR Code dentro da câmera</p>
        </div>
      </header>

      <div class="scanner-camera-area">
        <div id="qrReader"></div>

        <div class="scanner-instruction">
          Aponte a câmera para a etiqueta do produto
        </div>
      </div>

      <div class="scanner-footer">
        <div id="qrScannerStatus" aria-live="polite">
          Preparando câmera...
        </div>

        <button class="btn btn-primary"
          onclick="renderScanner()">
          ↻ Reiniciar câmera
        </button>
      </div>

    </section>
  `;

  try {
    await loadExternalScript(
      "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js",
      "Html5Qrcode"
    );

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Não foi possível acessar a câmera neste navegador."
      );
    }

    await stopQrScanner();

    const scanner = new Html5Qrcode("qrReader");
    window.activeWorkspaceQrScanner = scanner;

    await scanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: { width: 230, height: 230 } },
      async decodedText => {
        await stopQrScanner();
        await handleScannedQr(decodedText);
      },
      () => {}
    );

    const status = $("qrScannerStatus");

    if (status) {
      status.textContent =
        "Câmera ativa. Aponte para a etiqueta do produto.";
    }

  } catch (err) {
    console.error("Erro ao iniciar escâner:", err);

    const status = $("qrScannerStatus");

    if (status) {
      status.textContent =
        err.message || "Não foi possível iniciar a câmera.";
    }

    showToast(
      err.message || "Não foi possível iniciar a câmera."
    );
  }
}


async function printProductLabel(productId) {
  const product = getData().products.find(p => p.id === productId);
  if (!product) {
    showToast("Produto não encontrado.");
    return;
  }

  try {
    
await loadExternalScript(
  "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js",
  "QRCode"
);

const qrValue = String(product.qrId || product.id);

const qrContainer = document.createElement("div");

new QRCode(qrContainer, {
  text: qrValue,
  width: 240,
  height: 240,
  colorDark: "#000000",
  colorLight: "#ffffff",
  correctLevel: QRCode.CorrectLevel.M
});

const qrCanvas = qrContainer.querySelector("canvas");

if (!qrCanvas) {
  throw new Error("Não foi possível criar a imagem do QR Code.");
}

const qrData = qrCanvas.toDataURL("image/png");
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      showToast("Permita janelas pop-up para imprimir a etiqueta.");
      return;
    }

    printWindow.document.write(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Etiqueta ${esc(product.name)}</title>
<style>
  @page { size: 50mm 30mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 50mm; height: 30mm; font-family: Arial, sans-serif; }
  .label { width: 50mm; height: 30mm; padding: 2mm; display: flex; align-items: center; gap: 2mm; overflow: hidden; }
  img { width: 24mm; height: 24mm; object-fit: contain; }
  .info { min-width: 0; flex: 1; }
  .name { font-size: 9pt; line-height: 1.15; font-weight: 700; overflow-wrap: anywhere; max-height: 13mm; overflow: hidden; }
  .code { font-size: 7pt; margin-top: 2mm; color: #333; overflow-wrap: anywhere; }
  @media screen { body { margin: 12px; } }
</style>
</head>
<body>
  <div class="label">
    <img src="${qrData}" alt="QR Code">
    <div class="info">
      <div class="name">${esc(product.name)}</div>
      <div class="code">${esc(product.code || "")}</div>
    </div>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`);
    printWindow.document.close();
  } catch (err) {
    console.error(err);
    showToast("Não foi possível gerar a etiqueta: " + err.message);
  }
}

async function handleScannedQr(qrValue) {
  const product = getData().products.find(p =>
    String(p.qrId || p.id) === String(qrValue).trim()
  );

  if (!product) {
    showToast("Este QR Code não pertence a um produto desta empresa.");
    return;
  }

  if (!canMoveWorkspaceStock()) {
    showToast("Você precisa ter vínculo ativo com esta empresa para movimentar o estoque.");
    return;
  }

  $("modalRoot").innerHTML = `
    <div class="modal-backdrop" role="presentation">
      <section class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h2 style="margin:0">Produto identificado</h2>
          <button class="btn" onclick="closeModal()">✕</button>
        </div>
        <h3>${esc(product.name)}</h3>
        <p class="muted">Saldo atual: <strong>${Number(product.real || 0)}</strong></p>
        <form id="qrMovementForm">
          <div class="field">
            <label for="qrMovementType">O que deseja fazer?</label>
            <select id="qrMovementType">
              <option value="saida">Tirar do sistema (saída)</option>
              <option value="entrada">Colocar no sistema (entrada)</option>
            </select>
          </div>
          <div class="field" style="margin-top:12px">
            <label for="qrMovementQty">Quantidade</label>
            <input id="qrMovementQty" type="number" min="1" step="1" value="1" required>
          </div>
          <div class="field" style="margin-top:12px">
            <label for="qrMovementNote">Observação (opcional)</label>
            <input id="qrMovementNote" maxlength="180" placeholder="Ex.: retirada para setor">
          </div>
          <div class="form-actions">
            <button class="btn btn-primary" type="submit">Confirmar movimentação</button>
            <button class="btn" type="button" onclick="closeModal();navigate('scanner')">Cancelar</button>
          </div>
        </form>
      </section>
    </div>
  `;

  $("qrMovementForm").addEventListener("submit", async e => {
    e.preventDefault();

    const type = $("qrMovementType").value;
    const qty = Number($("qrMovementQty").value);
    const note = $("qrMovementNote").value.trim();

    if (!Number.isInteger(qty) || qty <= 0) {
      showToast("Informe uma quantidade inteira maior que zero.");
      return;
    }

    try {
      if (!legacyMode) {
        const { error } = await window.sb.rpc("register_stock_movement", {
          p_product_id: product.id,
          p_movement_type: type,
          p_quantity: qty,
          p_notes: note || null
        });
        if (error) throw error;
        await loadWorkspaceData();
      } else {
        const item = getData().products.find(p => p.id === product.id);
        const next = Number(item.real || 0) + (type === "entrada" ? qty : -qty);
        if (next < 0) throw new Error("Estoque insuficiente.");
        item.real = next;
        item.expected = Math.max(0, Number(item.expected || 0) + (type === "entrada" ? qty : -qty));
        getData().movements.unshift({
          id: uid(),
          date: todayKey(),
          time: new Date().toLocaleTimeString("pt-BR", {hour:"2-digit",minute:"2-digit"}),
          productId: item.id,
          productName: item.name,
          qty,
          direction: type === "entrada" ? "+" : "-",
          requester: currentUser.name,
          note,
          balanceAfter: next,
          createdAt: new Date().toISOString()
        });
        await saveData(getData());
      }

      closeModal();
      showToast(type === "entrada" ? "Entrada registrada!" : "Saída registrada!");
      navigate("daily");
    } catch (err) {
      console.error(err);
      showToast("Não foi possível registrar: " + err.message);
    }
  });
}

/* =========================================================
   CONTROLE DE ESTOQUE
========================================================= */

function renderStock() {
  const list = getData().products;

  const diffs = list.filter(
    p => Number(p.expected || 0) !== Number(p.real || 0)
  );

  const low = list.filter(
    p => Number(p.real || 0) <= Number(p.min || 0)
  );

  $("main").innerHTML = `
    ${pageHead(
      "Controle de estoque",
      "Compare o saldo registrado com a contagem física real."
    )}

    <div class="grid">

      <div class="card stat">
        <div class="stat-icon">▦</div>
        <div>
          <span>Itens cadastrados</span>
          <strong>${list.length}</strong>
        </div>
      </div>

      <div class="card stat">
        <div class="stat-icon">⇄</div>
        <div>
          <span>Divergências</span>
          <strong>${diffs.length}</strong>
        </div>
      </div>

      <div class="card stat">
        <div class="stat-icon">⚠</div>
        <div>
          <span>Estoque baixo</span>
          <strong>${low.length}</strong>
        </div>
      </div>

      <div class="card stat">
        <div class="stat-icon">▤</div>
        <div>
          <span>Unidades físicas</span>
          <strong>${list.reduce((s, p) => s + Number(p.real || 0), 0)}</strong>
        </div>
      </div>

    </div>

    ${
      list.length
        ? `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Produto</th>
                  <th>Localização</th>
                  <th>Registrado</th>
                  <th>Físico</th>
                  <th>Diferença</th>
                  <th>Situação</th>
                  <th>Ação</th>
                </tr>
              </thead>

              <tbody>
                ${
                  list.map(p => {
                    const d =
                      Number(p.real || 0) - Number(p.expected || 0);

                    const s = productStatus(p);

                    return `
                      <tr>
                        <td>
                          <strong>${esc(p.name)}</strong><br>
                          <span class="small muted">${esc(p.code || "")}</span>
                        </td>

                        <td>${esc(p.location || "—")}</td>
                        <td>${Number(p.expected || 0)}</td>
                        <td>${Number(p.real || 0)}</td>

                        <td style="font-weight:bold;color:${d === 0 ? "var(--green)" : "var(--red)"}">
                          ${d > 0 ? "+" : ""}${d}
                        </td>

                        <td>
                          <span class="pill ${d === 0 ? "" : s.cls}">
                            ${d === 0 ? "Conferido" : s.label + " / Divergência"}
                          </span>
                        </td>

                        <td>
                          ${canManageWorkspace() ? `
                            <button class="btn btn-small"
                              onclick="quickCount('${esc(p.id)}')">
                              Atualizar contagem
                            </button>
                          ` : `<span class="small muted">Somente leitura</span>`}
                        </td>
                      </tr>
                    `;
                  }).join("")
                }
              </tbody>
            </table>
          </div>
        `
        : `
          <div class="card empty">
            <strong>Nenhum produto para conferir.</strong>
          </div>
        `
    }
  `;
}

async function quickCount(id) {
  const p = getData().products.find(x => x.id === id);

  if (!p) return;

  const value = prompt(
    "Quantidade física encontrada para " + p.name + ":",
    String(p.real || 0)
  );

  if (value === null) return;

  if (
    value.trim() === "" ||
    !Number.isInteger(Number(value)) ||
    Number(value) < 0
  ) {
    showToast("Informe um número inteiro válido.");
    return;
  }

  const data = getData();
  const item = data.products.find(x => x.id === id);

  if (!legacyMode && !canManageWorkspace()) {
    showToast("Somente o administrador pode ajustar a contagem física.");
    return;
  }

  try {
    if (!legacyMode) {
      const { error } = await window.sb
        .from("workspace_products")
        .update({
          real_stock: Number(value),
          updated_at: new Date().toISOString()
        })
        .eq("id", id)
        .eq("workspace_id", currentWorkspace.id);
      if (error) throw error;
      await loadWorkspaceData();
    } else {
      item.real = Number(value);
      item.updatedAt = new Date().toISOString();
      await saveData(data);
    }
    renderStock();
    showToast("Contagem atualizada.");
  } catch (err) {
    console.error(err);
    showToast("Não foi possível salvar a contagem.");
  }
}

/* =========================================================
   AGENDA DE MOVIMENTAÇÕES
========================================================= */

function todayKey() {
  const d = new Date();

  return d.getFullYear() + "-" +
    String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0");
}

function fmtDate(key) {
  if (!key) return "—";

  const a = key.split("-");

  return a.length === 3
    ? a[2] + "/" + a[1] + "/" + a[0]
    : key;
}

function dailyDraftRows() {
  return Array.from(
    document.querySelectorAll("#dailyRows tr")
  ).map(tr => ({
    productId: tr.querySelector(".daily-product")?.value || "",
    direction: tr.querySelector(".daily-direction")?.value || "-",
    qty: Number(tr.querySelector(".daily-qty")?.value || 0),
    requester: tr.querySelector(".daily-requester")?.value.trim() || "",
    note: tr.querySelector(".daily-note")?.value.trim() || ""
  })).filter(r =>
    r.productId ||
    r.requester ||
    r.note ||
    r.qty !== 1
  );
}

function addDailyRow(values = {}) {
  const body = $("dailyRows");

  if (!body) return;

  const tr = document.createElement("tr");

  tr.innerHTML = `
    <td data-label="Material / produto">
      <input class="daily-product"
        list="dailyProductList"
        autocomplete="off"
        placeholder="Digite o nome do material"
        aria-label="Produto"
        value="${esc(values.productName || "")}">
    </td>

    <td data-label="Movimento (+ / −)">
      <select class="daily-direction sign-select ${values.direction === "+" ? "plus" : "minus"}"
        aria-label="Tipo de movimento"
        onchange="this.classList.toggle('plus',this.value==='+');this.classList.toggle('minus',this.value==='-')">

        <option value="-" ${values.direction !== "+" ? "selected" : ""}>
          − Saída
        </option>

        <option value="+" ${values.direction === "+" ? "selected" : ""}>
          ＋ Devolução/entrada
        </option>
      </select>
    </td>

    <td data-label="Quantidade">
      <input class="daily-qty qty-input"
        type="number" min="1" step="1"
        inputmode="numeric"
        value="${values.qty ? Math.abs(Number(values.qty)) : 1}"
        aria-label="Quantidade">
    </td>

    <td data-label="Quem pediu / observação">
      <input class="daily-requester" maxlength="100"
        value="${esc(values.requester || "")}"
        placeholder="Quem pediu (opcional)"
        aria-label="Solicitante">

      <input class="daily-note" maxlength="180"
        value="${esc(values.note || "")}"
        placeholder="Observação (opcional)"
        aria-label="Observação"
        style="margin-top:6px">
    </td>

    <td data-label="Remover linha">
      <button type="button" class="btn btn-small btn-danger"
        aria-label="Remover linha"
        onclick="this.closest('tr').remove()">
        Remover ×
      </button>
    </td>
  `;

  body.appendChild(tr);
}

function renderDaily() {
  const data = getData();
  const today = todayKey();

  const todayMoves = data.movements.filter(
    m => m.date === today
  );

  const net = todayMoves.reduce(
    (n, m) => n + (
      m.direction === "+"
        ? Number(m.qty || 0)
        : -Number(m.qty || 0)
    ),
    0
  );

  const low = data.products.filter(
    p => Number(p.real || 0) <= Number(p.min || 0)
  );

  const options = data.products
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))
    .map(p => `<option value="${esc(p.name)}"></option>`)
    .join("");

  $("main").innerHTML = `
    ${pageHead(
      "Agenda de materiais",
      "Lance retiradas e devoluções em uma planilha simples. O saldo do estoque muda assim que você confirma.",
      `<button class="btn" onclick="exportDailyCSV()">⇩ Exportar CSV</button>`
    )}

    <div class="daily-intro">
      <div class="intro-icon">▦</div>
      <div>
        <strong>
          Uma linha por material. Use − para retirar e + para devolver ou acrescentar.
        </strong>
        <p>
          Digite o nome do produto já cadastrado, escolha o sinal e a quantidade.
          Ao confirmar, o saldo será atualizado no estoque e o lançamento ficará no histórico.
        </p>
      </div>
    </div>

    ${
      low.length
        ? `
          <div class="card" style="margin-bottom:16px">
            <h2>⚠ Estoque baixo</h2>

            ${
              low.map(p => `
                <div class="stock-alert ${Number(p.real || 0) <= 0 ? "out" : ""}">
                  <span>⚠</span>
                  <div>
                    <strong>${esc(p.name)}</strong>
                    — saldo atual <b>${Number(p.real || 0)}</b>,
                    mínimo ${Number(p.min || 0)}.
                  </div>
                </div>
              `).join("")
            }
          </div>
        `
        : ""
    }

    <div class="daily-summary">
      <div class="daily-chip"><b>Data:</b> ${fmtDate(today)}</div>
      <div class="daily-chip"><b>Lançamentos hoje:</b> ${todayMoves.length}</div>
      <div class="daily-chip">
        <b>Saldo líquido de movimentos:</b>
        ${net > 0 ? "+" : ""}${net}
      </div>
    </div>

    <datalist id="dailyProductList">${options}</datalist>

    <div class="card">
      <div class="section-title">
        <h2 style="margin:0">Planilha de movimentação</h2>
        <span class="small muted">Não precisa preencher todas as colunas</span>
      </div>

      ${
        data.products.length
          ? `
            <div class="sheet-wrap">
              <table class="sheet">
                <thead>
                  <tr>
                    <th>Material / produto</th>
                    <th>Movimento</th>
                    <th>Quantidade</th>
                    <th>Solicitante / observação</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody id="dailyRows"></tbody>
              </table>
            </div>

            <div class="sheet-actions">
              <button class="btn" onclick="addDailyRow()">＋ Nova linha</button>
              <button class="btn" onclick="clearDailyRows()">Limpar linhas</button>
              ${canMoveWorkspaceStock() ? `
                <button class="btn btn-primary" onclick="confirmDailyIssue()">
                  ✓ Enviar e atualizar estoque
                </button>
              ` : `<span class="small muted">A movimentação exige vínculo ativo de funcionário nesta empresa.</span>`}
            </div>
          `
          : `
            <div class="empty">
              <div class="big">▦</div>
              <strong>Cadastre seus materiais primeiro.</strong>
              <p>
                Depois, basta digitar o nome aqui para registrar retirada ou devolução.
              </p>
              <button class="btn btn-primary" onclick="newProductPage()">
                ＋ Cadastrar material
              </button>
            </div>
          `
      }
    </div>

    <div class="card daily-history">
      <div class="section-title">
        <h2 style="margin:0">Movimentações de hoje</h2>
        <span class="small muted">${fmtDate(today)}</span>
      </div>
      ${renderMovementTable(todayMoves)}
    </div>

    <div class="card daily-history">
      <div class="section-title">
        <h2 style="margin:0">Histórico completo</h2>
        <button class="btn btn-small" onclick="showAllMovements()">Ver tudo</button>
      </div>
      <div id="allMovements">
        ${renderMovementTable(data.movements.slice(0, 30))}
      </div>
    </div>
  `;

  if (data.products.length) {
    addDailyRow();
    addDailyRow();
  }
}

function clearDailyRows() {
  const b = $("dailyRows");

  if (!b) return;

  b.innerHTML = "";
  addDailyRow();
  addDailyRow();
}

function renderMovementTable(moves) {
  if (!moves.length) {
    return `
      <div class="empty">
        <strong>Nenhuma movimentação registrada ainda.</strong>
        <p>Os lançamentos confirmados aparecerão aqui.</p>
      </div>
    `;
  }

  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Data / hora</th>
            <th>Produto</th>
            <th>Movimento</th>
            <th>Solicitante</th>
            <th>Observação</th>
            <th>Saldo após</th>
          </tr>
        </thead>

        <tbody>
          ${
            moves.map(m => {
              const q = Number(m.qty || 0);
              const positive =
                m.direction === "+" || m.type === "entry";

              return `
                <tr>
                  <td>
                    ${fmtDate(m.date)}<br>
                    <span class="small muted">${esc(m.time || "")}</span>
                  </td>

                  <td><strong>${esc(m.productName || "Produto removido")}</strong></td>

                  <td style="font-weight:800;color:${positive ? "var(--green)" : "var(--red)"}">
                    ${positive ? "+" : "−"}${Math.abs(q)}
                  </td>

                  <td>${esc(m.requester || "—")}</td>
                  <td>${esc(m.note || "—")}</td>

                  <td>
                    <span class="balance-badge">
                      ${Number.isInteger(Number(m.balanceAfter)) ? Number(m.balanceAfter) : "—"}
                    </span>
                  </td>
                </tr>
              `;
            }).join("")
          }
        </tbody>
      </table>
    </div>
  `;
}

async function confirmDailyIssue() {
  const rows = dailyDraftRows();

  if (!rows.length) {
    showToast("Adicione pelo menos um material à planilha.");
    return;
  }

  const data = getData();
  const resolved = [];

  for (const r of rows) {
    if (!r.productId && !r.requester && !r.note && r.qty === 1) {
      continue;
    }

    if (!r.productId) {
      showToast("Digite o nome do produto em todas as linhas usadas.");
      return;
    }

    if (!Number.isInteger(r.qty) || r.qty < 1) {
      showToast("Use uma quantidade inteira maior que zero.");
      return;
    }

    const p = data.products.find(x =>
      x.name.trim().toLocaleLowerCase("pt-BR") ===
      r.productId.trim().toLocaleLowerCase("pt-BR")
    );

    if (!p) {
      showToast(
        `“${r.productId}” não está cadastrado. Cadastre o material primeiro ou confira a escrita.`
      );
      return;
    }

    resolved.push({ ...r, product: p });
  }

  if (!resolved.length) {
    showToast("Preencha pelo menos uma linha válida.");
    return;
  }

  const totals = {};

  for (const r of resolved) {
    const delta =
      (r.direction === "+" ? 1 : -1) * r.qty;

    totals[r.product.id] =
      (totals[r.product.id] || 0) + delta;
  }

  for (const [id, delta] of Object.entries(totals)) {
    const p = data.products.find(x => x.id === id);

    if (Number(p.real || 0) + delta < 0) {
      showToast(
        `Saldo insuficiente para ${p.name}: disponível ${Number(p.real || 0)}. Não é possível retirar essa quantidade.`
      );
      return;
    }
  }

  const outs = resolved
    .filter(r => r.direction === "-")
    .reduce((n, r) => n + r.qty, 0);

  const ins = resolved
    .filter(r => r.direction === "+")
    .reduce((n, r) => n + r.qty, 0);

  if (!confirm(
    `Confirmar ${resolved.length} linha(s)?\n` +
    `− Saídas: ${outs} unidade(s)\n` +
    `+ Entradas/devoluções: ${ins} unidade(s)\n` +
    `O estoque será atualizado imediatamente.`
  )) {
    return;
  }

  if (!legacyMode) {
    if (!canMoveWorkspaceStock()) {
      showToast("É necessário ter vínculo ativo com esta empresa para movimentar o estoque.");
      return;
    }

    let completed = 0;
    try {
      for (const r of resolved) {
        const noteParts = [];
        if (r.requester) noteParts.push("Solicitante: " + r.requester);
        if (r.note) noteParts.push(r.note);

        const { error } = await window.sb.rpc("register_stock_movement", {
          p_product_id: r.product.id,
          p_movement_type: r.direction === "+" ? "entrada" : "saida",
          p_quantity: r.qty,
          p_notes: noteParts.join(" | ") || null
        });

        if (error) throw error;
        completed++;
      }

      await loadWorkspaceData();
      renderDaily();
      showToast("Movimentações confirmadas: " + completed + " lançamento(s).");
    } catch (err) {
      console.error("Falha nas movimentações compartilhadas:", err);
      try {
        await loadWorkspaceData();
        renderDaily();
      } catch (refreshError) {
        console.error(refreshError);
      }

      showToast(
        completed
          ? completed + " lançamento(s) foram salvos. O próximo falhou: " + err.message
          : "Não foi possível registrar a movimentação: " + err.message
      );
    }
    return;
  }

  const now = new Date();
  const date = todayKey();

  const time = now.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit"
  });

  if (!Array.isArray(data.movements)) {
    data.movements = [];
  }

  resolved.forEach(r => {
    const p = data.products.find(x => x.id === r.product.id);

    const delta =
      (r.direction === "+" ? 1 : -1) * r.qty;

    p.real = Number(p.real || 0) + delta;
    p.expected = Math.max(
      0,
      Number(p.expected || 0) + delta
    );

    p.updatedAt = now.toISOString();

    data.movements.unshift({
      id: uid(),
      date,
      time,
      productId: p.id,
      productName: p.name,
      qty: r.qty,
      direction: r.direction,
      requester: r.requester,
      note: r.note,
      balanceAfter: p.real,
      createdAt: now.toISOString()
    });
  });

  try {
    await saveData(data);

    renderDaily();
    showToast("Movimentações confirmadas: estoque atualizado!");

  } catch (err) {
    console.error(err);
    showToast("Falha ao salvar as movimentações no banco.");
  }
}

function showAllMovements() {
  const box = $("allMovements");

  if (box) {
    box.innerHTML = renderMovementTable(getData().movements);
  }
}

function exportDailyCSV() {
  const data = getData();
  const moves = data.movements;

  const headers = [
    "Data",
    "Hora",
    "Produto",
    "Movimento",
    "Quantidade",
    "Solicitante",
    "Observação",
    "Saldo após"
  ];

  const rows = moves.map(m => [
    m.date,
    m.time,
    m.productName,
    (m.direction === "+" || m.type === "entry")
      ? "Entrada/devolução"
      : "Saída",
    m.qty,
    m.requester,
    m.note,
    m.balanceAfter
  ]);

  const csv = [headers, ...rows]
    .map(r =>
      r.map(v =>
        '"' + String(v ?? "").replace(/"/g, '""') + '"'
      ).join(";")
    )
    .join("\r\n");

  downloadBlob(
    "\uFEFF" + csv,
    "agenda_movimentacoes_almoxarifado.csv",
    "text/csv;charset=utf-8"
  );

  showToast("Agenda exportada em CSV.");
}

/* =========================================================
   RELATÓRIOS
========================================================= */

function renderReports() {
  const list = getData().products;

  const diffs = list.filter(
    p => Number(p.expected || 0) !== Number(p.real || 0)
  );

  const low = list.filter(
    p => Number(p.real || 0) <= Number(p.min || 0)
  );

  const shortage = list.reduce(
    (s, p) => s + Math.max(
      0,
      Number(p.expected || 0) - Number(p.real || 0)
    ),
    0
  );

  const excess = list.reduce(
    (s, p) => s + Math.max(
      0,
      Number(p.real || 0) - Number(p.expected || 0)
    ),
    0
  );

  $("main").innerHTML = `
    ${pageHead(
      "Relatórios",
      "Resumo das divergências e da situação do estoque.",
      `<button class="btn" onclick="exportStockCSV()">⇩ Exportar CSV</button>`
    )}

    <div class="result-box" style="margin-bottom:18px">

      <div class="card">
        <span class="muted small">Produtos cadastrados</span>
        <strong style="display:block;font-size:28px;margin-top:8px">
          ${list.length}
        </strong>
      </div>

      <div class="card">
        <span class="muted small">Produtos com divergência</span>
        <strong style="display:block;font-size:28px;margin-top:8px">
          ${diffs.length}
        </strong>
      </div>

      <div class="card">
        <span class="muted small">Unidades faltantes</span>
        <strong style="display:block;font-size:28px;margin-top:8px">
          ${shortage}
        </strong>
      </div>

      <div class="card">
        <span class="muted small">Unidades excedentes</span>
        <strong style="display:block;font-size:28px;margin-top:8px">
          ${excess}
        </strong>
      </div>

    </div>

    <div class="card" style="margin-bottom:18px">
      <h2>Produtos com estoque baixo</h2>

      ${
        low.length
          ? `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Produto</th>
                    <th>Registrado</th>
                    <th>Físico</th>
                    <th>Mínimo</th>
                  </tr>
                </thead>

                <tbody>
                  ${
                    low.map(p => `
                      <tr>
                        <td>${esc(p.name)}</td>
                        <td>${Number(p.expected || 0)}</td>
                        <td>${Number(p.real || 0)}</td>
                        <td>${Number(p.min || 0)}</td>
                      </tr>
                    `).join("")
                  }
                </tbody>
              </table>
            </div>
          `
          : `<p class="muted">Nenhum produto está abaixo do limite mínimo.</p>`
      }
    </div>

    <div class="card">
      <h2>Produtos com divergências</h2>

      ${
        diffs.length
          ? `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Produto</th>
                    <th>Registrado</th>
                    <th>Físico</th>
                    <th>Diferença</th>
                  </tr>
                </thead>

                <tbody>
                  ${
                    diffs.map(p => {
                      const d =
                        Number(p.real || 0) -
                        Number(p.expected || 0);

                      return `
                        <tr>
                          <td>${esc(p.name)}</td>
                          <td>${Number(p.expected || 0)}</td>
                          <td>${Number(p.real || 0)}</td>
                          <td style="color:var(--red);font-weight:bold">
                            ${d > 0 ? "+" : ""}${d}
                          </td>
                        </tr>
                      `;
                    }).join("")
                  }
                </tbody>
              </table>
            </div>
          `
          : `<p class="muted">Todas as quantidades estão iguais.</p>`
      }
    </div>
  `;
}

function exportStockCSV() {
  const list = getData().products;

  const headers = [
    "Nome",
    "Código",
    "Descrição",
    "Registrado",
    "Físico",
    "Diferença",
    "Mínimo",
    "Fornecedor",
    "Telefone",
    "Localização"
  ];

  const rows = list.map(p => [
    p.name,
    p.code,
    p.description,
    p.expected,
    p.real,
    Number(p.real || 0) - Number(p.expected || 0),
    p.min,
    p.supplier,
    p.supplierPhone,
    p.location
  ]);

  const csv = [headers, ...rows]
    .map(r =>
      r.map(v =>
        '"' + String(v ?? "").replace(/"/g, '""') + '"'
      ).join(";")
    )
    .join("\r\n");

  downloadBlob(
    "\uFEFF" + csv,
    "relatorio_estoque.csv",
    "text/csv;charset=utf-8"
  );

  showToast("Relatório CSV exportado.");
}

/* =========================================================
   MINHA CONTA
========================================================= */

function editSystemSetup() {
  const purpose = currentUser.purpose || "almoxarifado";
  const name = currentUser.systemName || "";

  $("modalRoot").innerHTML = `
    <div class="modal-backdrop" role="presentation">
      <div class="modal" role="dialog" aria-modal="true">

        <h2>Personalizar sistema</h2>

        <form id="editSystemForm">

          <div class="field">
            <label for="editPurpose">Finalidade</label>

            <select id="editPurpose">
              <option value="almoxarifado">Sistema de Almoxarifado</option>
              <option value="estoque">Sistema de Controle de Estoque</option>
              <option value="loja">Sistema de Gestão de Loja</option>
              <option value="producao">Sistema de Gestão da Produção</option>
            </select>
          </div>

          <div class="field" style="margin-top:12px">
            <label for="editSystemName">Nome personalizado (opcional)</label>

            <input id="editSystemName" maxlength="60"
              value="${esc(name)}"
              placeholder="Ex.: Gestão da Minha Loja">
          </div>

          <div class="form-actions" style="margin-top:18px">
            <button class="btn btn-primary" type="submit">Salvar</button>
            <button class="btn" type="button"
              onclick="$('modalRoot').innerHTML=''">
              Cancelar
            </button>
          </div>

        </form>
      </div>
    </div>
  `;

  $("editPurpose").value = purpose;

  $("editSystemForm").addEventListener("submit", async e => {
    e.preventDefault();

    try {
      await saveUserProfile(
        $("editPurpose").value,
        $("editSystemName").value
      );

      $("modalRoot").innerHTML = "";
      navigate("account");
      showToast("Personalização salva.");

    } catch (err) {
      console.error(err);
      showToast("Não foi possível salvar a personalização.");
    }
  });
}

function renderAccount() {
  $("main").innerHTML = `
    ${pageHead(
      "Minha conta",
      "Gerencie os dados básicos do seu perfil."
    )}

    <div class="notice warning">
      <strong>Conta online:</strong>
      autenticação gerenciada pelo Supabase.
      Seus dados são protegidos por políticas de acesso do banco.
    </div>

    <form id="accountForm" class="card">
      <div class="form-grid">

        <div class="field">
          <label for="accountName">Nome</label>
          <input id="accountName" required maxlength="100"
            value="${esc(currentUser.name)}">
        </div>

        <div class="field">
          <label for="accountEmail">E-mail</label>
          <input id="accountEmail" type="email"
            value="${esc(currentUser.email)}" disabled>
          <p class="small muted">Não editável nesta versão.</p>
        </div>

      </div>

      <div class="form-actions">
        <button class="btn btn-primary">Salvar perfil</button>
      </div>
    </form>

    ${legacyMode ? `
      <div class="card" style="margin-top:18px">
        <h2>Conta online</h2>
        <p class="muted">
          Seus dados pessoais antigos são sincronizados pelo banco de dados.
        </p>
        <button class="btn btn-danger" onclick="deleteMyAccount()">
          Excluir meus dados pessoais antigos
        </button>
      </div>
    ` : `
      <div class="card" style="margin-top:18px">
        <h2>Conta da empresa</h2>
        <p class="muted">
          Seu acesso à empresa é gerenciado pelos administradores. Para sair desta empresa, solicite ao administrador a alteração do seu vínculo.
        </p>
      </div>
    `}
  `;

  $("accountForm").addEventListener("submit", async e => {
    e.preventDefault();

    const name = $("accountName").value.trim();

    if (!name) {
      showToast("Informe seu nome.");
      return;
    }

    try {
      const { error } = await window.sb.auth.updateUser({
        data: { name }
      });

      if (error) throw error;

      currentUser.name = name;

      $("userNameTop").textContent = name;
      $("userAvatar").textContent = name.charAt(0).toUpperCase();

      showToast("Perfil atualizado.");

    } catch (err) {
      console.error(err);
      showToast("Erro ao atualizar perfil: " + err.message);
    }
  });
}

async function deleteMyAccount() {
  if (!confirm(
    "Esta ação apagará os dados de trabalho desta conta. Deseja continuar?"
  )) {
    return;
  }

  try {
    const { error } = await window.sb
      .from("workspace_data")
      .delete()
      .eq("user_id", currentUser.id);

    if (error) throw error;

    cachedData = emptyData();

    await logout();

    showToast(
      "Dados de trabalho excluídos. Para excluir a identidade de login, use a administração do Supabase."
    );

  } catch (err) {
    console.error(err);
    showToast("Erro ao excluir os dados: " + err.message);
  }
}

/* =========================================================
   CONTATOS E FORNECEDORES
========================================================= */

function renderContacts() {
  const data = getData();

  $("main").innerHTML = `
    ${pageHead(
      "Contatos e fornecedores",
      "Guarde telefones e abra uma conversa no WhatsApp sem sair do sistema.",
      `<button class="btn btn-primary" onclick="showContactForm()">＋ Novo contato</button>`
    )}

    <div class="notice">
      Os contatos são sincronizados com os demais dados da sua conta.
      Para WhatsApp, use o número com DDD.
    </div>

    <div id="contactFormRoot"></div>

    ${
      data.contacts.length
        ? `
          <div class="contact-grid">
            ${
              data.contacts.map(c => `
                <article class="card contact-card">

                  <div class="contact-avatar">
                    ${esc((c.name || "?").trim().charAt(0).toUpperCase())}
                  </div>

                  <div class="contact-info">
                    <h3>${esc(c.name)}</h3>

                    <div class="muted small">
                      ${esc(c.company || "Contato / fornecedor")}
                    </div>

                    <div class="contact-phone">
                      ${esc(c.phone || "Sem telefone")}
                    </div>

                    ${
                      c.notes
                        ? `<p class="small muted">${esc(c.notes)}</p>`
                        : ""
                    }

                    <div class="form-actions">
                      <button class="btn btn-primary"
                        onclick="openWhatsApp('${String(c.phone || "").replace(/\D/g, "")}')">
                        ☏ WhatsApp
                      </button>

                      <button class="btn"
                        onclick="showContactForm('${esc(c.id)}')">
                        Editar
                      </button>

                      <button class="btn btn-danger"
                        onclick="deleteContact('${esc(c.id)}')">
                        Excluir
                      </button>
                    </div>
                  </div>
                </article>
              `).join("")
            }
          </div>
        `
        : `
          <div class="card empty">
            <div class="big">☎</div>
            <strong>Nenhum contato cadastrado</strong>
            <p>
              Adicione fornecedores, responsáveis ou pessoas que pedem materiais.
            </p>
            <button class="btn btn-primary" onclick="showContactForm()">
              ＋ Adicionar primeiro contato
            </button>
          </div>
        `
    }
  `;
}

function showContactForm(id = "") {
  const data = getData();

  const c = data.contacts.find(x => x.id === id) || {
    name: "",
    company: "",
    phone: "",
    notes: ""
  };

  $("contactFormRoot").innerHTML = `
    <form class="card contact-form" id="contactForm">

      <div class="section-title">
        <h2 style="margin:0">${id ? "Editar contato" : "Novo contato"}</h2>

        <button type="button" class="btn btn-small"
          onclick="$('contactFormRoot').innerHTML=''">
          Fechar
        </button>
      </div>

      <div class="form-grid">

        <div class="field">
          <label for="cName">Nome *</label>
          <input id="cName" required maxlength="120"
            value="${esc(c.name)}" placeholder="Nome da pessoa">
        </div>

        <div class="field">
          <label for="cCompany">Empresa / tipo</label>
          <input id="cCompany" maxlength="150"
            value="${esc(c.company)}"
            placeholder="Fornecedor, setor, empresa">
        </div>

        <div class="field">
          <label for="cPhone">Telefone / WhatsApp *</label>
          <input id="cPhone" type="tel" required maxlength="40"
            value="${esc(c.phone)}"
            placeholder="Ex.: (28) 99999-9999">
        </div>

        <div class="field">
          <label for="cNotes">Observações</label>
          <input id="cNotes" maxlength="300"
            value="${esc(c.notes)}"
            placeholder="O que fornece ou contato de referência">
        </div>

      </div>

      <div class="form-actions">
        <button class="btn btn-primary" type="submit">
          Salvar contato
        </button>
      </div>
    </form>
  `;

  $("contactForm").addEventListener("submit", async e => {
    e.preventDefault();

    const d = getData();

    const item = {
      id: id || uid(),
      name: $("cName").value.trim(),
      company: $("cCompany").value.trim(),
      phone: $("cPhone").value.trim(),
      notes: $("cNotes").value.trim()
    };

    if (!item.name || !item.phone) {
      showToast("Informe nome e telefone.");
      return;
    }

    const i = d.contacts.findIndex(x => x.id === item.id);

    if (i >= 0) {
      d.contacts[i] = item;
    } else {
      d.contacts.unshift(item);
    }

    try {
      await saveData(d);
      renderContacts();
      showToast("Contato salvo.");

    } catch (err) {
      console.error(err);
      showToast("Não foi possível salvar o contato.");
    }
  });
}

function openWhatsApp(phone) {
  const digits = String(phone || "").replace(/\D/g, "");

  if (!digits) {
    showToast("Cadastre um telefone primeiro.");
    return;
  }

  const full = digits.length <= 11
    ? "55" + digits
    : digits;

  window.open(
    "https://wa.me/" + full,
    "_blank",
    "noopener"
  );
}

async function deleteContact(id) {
  if (!confirm("Excluir este contato?")) return;

  const d = getData();

  d.contacts = d.contacts.filter(c => c.id !== id);

  try {
    await saveData(d);
    renderContacts();
    showToast("Contato excluído.");

  } catch (err) {
    console.error(err);
    showToast("Não foi possível excluir o contato.");
  }
}

/* =========================================================
   BACKUP E RESTAURAÇÃO
========================================================= */

function renderBackup() {
  $("main").innerHTML = `
    ${pageHead(
      "Backup de dados",
      "Exporte seus produtos ou importe um backup anterior."
    )}

    <div class="notice">
      <strong>Importante:</strong>
      faça backups regulares para manter uma cópia dos seus dados.
    </div>

    <div class="card" style="margin-bottom:18px">
      <h2>Exportar backup</h2>
      <p class="muted">Baixe produtos e fotos em um arquivo JSON.</p>

      <button class="btn btn-primary" onclick="exportBackup()">
        ⇩ Baixar backup JSON
      </button>
    </div>

    <div class="card">
      <h2>Importar backup</h2>
      <p class="muted">
        Os produtos serão adicionados à conta atual.
      </p>

      <label for="importFile">Arquivo JSON</label>

      <input id="importFile" type="file"
        accept=".json,application/json">

      <div class="form-actions">
        <button class="btn btn-primary" onclick="importBackup()">
          Importar backup
        </button>
      </div>
    </div>
  `;
}

function exportBackup() {
  downloadBlob(
    JSON.stringify({
      format: "almoxarifado-pro-v2",
      exportedAt: new Date().toISOString(),
      products: getData().products,
      movements: getData().movements,
      contacts: getData().contacts
    }, null, 2),
    "backup_almoxarifado.json",
    "application/json"
  );

  showToast("Backup exportado.");
}

function importBackup() {
  if (!legacyMode) {
    showToast("A importação direta de produtos para empresas será liberada em uma etapa própria. Seus dados atuais não foram alterados.");
    return;
  }

  const file = $("importFile").files[0];

  if (!file) {
    showToast("Escolha um arquivo JSON.");
    return;
  }

  if (file.size > 25 * 1024 * 1024) {
    showToast("O arquivo excede 25 MB.");
    return;
  }

  const reader = new FileReader();

  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);

      if (!parsed || !Array.isArray(parsed.products)) {
        throw new Error("Formato inválido");
      }

      const data = getData();
      let count = 0;

      parsed.products.forEach(p => {
        if (!p || typeof p.name !== "string" || !p.name.trim()) {
          return;
        }

        data.products.push({
          id: uid(),
          name: p.name.slice(0, 120),
          code: String(p.code || "").slice(0, 60),
          description: String(p.description || "").slice(0, 2000),
          expected: validQty(p.expected),
          real: validQty(p.real),
          min: validQty(p.min),
          supplier: String(p.supplier || "").slice(0, 150),
          supplierPhone: String(p.supplierPhone || "").slice(0, 40),
          location: String(p.location || "").slice(0, 120),
          notes: String(p.notes || "").slice(0, 2000),
          photo:
            typeof p.photo === "string" &&
            p.photo.startsWith("data:image/")
              ? p.photo
              : "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });

        count++;
      });

      if (Array.isArray(parsed.movements)) {
        data.movements = data.movements.concat(
          parsed.movements
            .filter(m =>
              m &&
              typeof m === "object" &&
              typeof m.productName === "string"
            )
            .map(m => ({
              ...m,
              id: uid(),
              qty: validQty(m.qty)
            }))
        );
      }

      if (Array.isArray(parsed.contacts)) {
        data.contacts = data.contacts.concat(
          parsed.contacts
            .filter(c => c && typeof c.name === "string")
            .map(c => ({
              ...c,
              id: uid()
            }))
        );
      }

      await saveData(data);

      showToast(count + " produto(s) importado(s).");
      navigate("products");

    } catch (err) {
      console.error("Erro ao importar backup:", err);
      showToast("Não foi possível importar o backup. Confira o arquivo.");
    }
  };

  reader.onerror = () => {
    showToast("Erro ao ler o arquivo de backup.");
  };

  reader.readAsText(file);
}

function validQty(v) {
  const n = Number(v);

  return Number.isInteger(n) &&
    n >= 0 &&
    n < 100000000
      ? n
      : 0;
}

/* =========================================================
   INICIALIZAÇÃO
========================================================= */

window.addEventListener("resize", () => {
  if (!matchMedia("(max-width:700px)").matches) {
    $("mobileOverlay").classList.remove("show");
  }
});

restoreSession();