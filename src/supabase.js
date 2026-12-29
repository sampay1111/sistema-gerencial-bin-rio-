
(function () {
  const url = window.SUPABASE_URL;
  const key = window.SUPABASE_ANON_KEY;

  if (!url || !key ||
      url.includes("SEU-PROJETO") ||
      key.includes("SUA_CHAVE_PUBLICA")) {
    console.error("Configure SUPABASE_URL e SUPABASE_ANON_KEY em public/config.js.");
    return;
  }

  if (!window.supabase || !window.supabase.createClient) {
    console.error("Biblioteca Supabase não foi carregada.");
    return;
  }

  window.sb = window.supabase.createClient(url, key);
})();
