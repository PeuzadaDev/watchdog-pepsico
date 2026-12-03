// Watchdog de câmeras PepsiCo: cruza a Surfsight (status, última conexão e
// alarmes da câmera) com o MyGeotab (última comunicação do rastreador do
// veículo, CDV e regional pelos grupos). Mesma arquitetura do Watchdog Bimbo.
// O resultado fica guardado por 15 minutos no Netlify.
import mapa, { ignorar } from "../../config/cameras.mjs";

const SURF = process.env.SURFSIGHT_API || "https://api-prod.surfsight.net";
const GEOTAB = "https://my.geotab.com/apiv1";
const CACHE_SEGUNDOS = 900;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" };
const limpar = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const semAcento = (x) => String(x || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

// ---------------- Grupos da PepsiCo no MyGeotab ----------------
// Regional: grupos que começam com "\" (\SP1, \SP2, \S1, \S2, \LNE)
// CDV: grupos "+CDV ..." ou "PEC ..."; Filial: grupos "#..."
const REGIONAIS = { SP1: "SP 1", SP2: "SP 2", S1: "Sul 1", S2: "Sul 2", LNE: "Leste / NE" };
const ACENTOS = { Ribeirao: "Ribeirão", Sao: "São", Jose: "José", Maceio: "Maceió", Goiania: "Goiânia", Uberlandia: "Uberlândia",
  Itajai: "Itajaí", Chapeco: "Chapecó", Ijui: "Ijuí", Florianopolis: "Florianópolis", Taubate: "Taubaté", Niteroi: "Niterói",
  Vitoria: "Vitória", Mourao: "Mourão", Beltrao: "Beltrão", Maringa: "Maringá", Aco: "Aço", Andre: "André", Jaguare: "Jaguaré" };
const titulo = (s) => s.toLowerCase()
  .replace(/(^|\s|\.|\/|-)(\S)/g, (m, a, b) => a + b.toUpperCase())
  .replace(/\b(Do|De|Da|Dos|Das|E)\b/g, (w) => w.toLowerCase())
  .replace(/\b(Abc|Sp|Bh|Rj|Dts|Sj|Pec)\b/g, (w) => w.toUpperCase())
  .replace(/\b[A-Za-z]+\b/g, (w) => ACENTOS[w] || w);

function montaGrupos(grupos) {
  const nome = {}, pai = {};
  for (const g of grupos) { nome[g.id] = (g.name || "").trim(); for (const c of g.children || []) pai[c.id] = g.id; }
  return (idsGrupos) => {
    let melhor = null, ni = false;
    for (const id of idsGrupos) {
      if (semAcento(nome[id]) === "no instalado") ni = true;
      let x = id, n = 0, cdv = "", reg = "", fil = "", sec = false;
      while (x && n++ < 25) {
        const nm = nome[x] || "";
        if (!fil && /^#/.test(nm)) fil = titulo(nm.replace(/^#\s*/, ""));
        if (!cdv && /^[+*]?\s*(CDV|PEC)\b/i.test(nm)) cdv = titulo(nm.replace(/^[+*]\s*/, "").replace(/^CDV\s+/i, ""));
        if (!reg && /^\\/.test(nm)) reg = REGIONAIS[nm.slice(1).trim().toUpperCase()] || nm.slice(1).trim();
        if (/^@SECUND/i.test(nm)) sec = true;
        x = pai[x];
      }
      if (cdv && (!melhor || (sec && !melhor.sec))) melhor = { cdv, reg, fil, sec };
    }
    return { ...(melhor || { cdv: "", reg: "", fil: "" }), ni };
  };
}

// ---------------- Surfsight ----------------
async function surf(path, token, opts = {}) {
  const r = await fetch(SURF + path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...(opts.headers || {}) }
  });
  const txt = await r.text();
  let j;
  try { j = JSON.parse(txt); } catch { j = { raw: txt.slice(0, 300) }; }
  if (!r.ok) {
    const msg = (j && (j.message || j.error || (j.data && j.data.message))) || txt.slice(0, 200);
    throw new Error(`Surfsight ${path.split("?")[0]} (${r.status}): ${msg}`);
  }
  return j;
}
function lista(j) {
  if (Array.isArray(j)) return j;
  if (j && Array.isArray(j.data)) return j.data;
  if (j && j.data && Array.isArray(j.data.items)) return j.data.items;
  if (j && Array.isArray(j.items)) return j.items;
  return [];
}
async function paginar(montarPath, token, limite) {
  const tudo = [];
  for (let offset = 0, voltas = 0; voltas < 20; voltas++, offset += limite) {
    const pagina = lista(await surf(montarPath(limite, offset), token));
    tudo.push(...pagina);
    if (pagina.length < limite) break;
  }
  return tudo;
}
async function dadosSurfsight() {
  const auth = await surf("/v2/authenticate", null, {
    method: "POST",
    body: JSON.stringify({ email: process.env.SURFSIGHT_EMAIL, password: process.env.SURFSIGHT_PASSWORD })
  });
  const token = (auth.data && (auth.data.token || auth.data.accessToken)) || auth.token || auth.accessToken ||
    (typeof auth.data === "string" ? auth.data : null);
  if (!token) throw new Error("Surfsight: login feito, mas não veio o token na resposta.");

  // Organização da PepsiCo: pelo ID cadastrado no Netlify, ou procurando pelo nome.
  let orgId = process.env.SURFSIGHT_ORG_ID, orgNome = "", orgs = [];
  if (!orgId) {
    orgs = lista(await surf("/v2/organizations", token));
    const busca = semAcento(process.env.SURFSIGHT_ORG_NOME || "pepsi");
    const achadas = orgs.filter((o) => semAcento(o.name).includes(busca));
    if (achadas.length !== 1) {
      const vistas = orgs.map((o) => `${o.id}=${o.name}`).join("; ");
      throw new Error((achadas.length
        ? `Mais de uma organização com "${busca}" no nome`
        : `Nenhuma organização com "${busca}" no nome`) + `. Cadastre SURFSIGHT_ORG_ID no Netlify. Organizações visíveis: ${vistas}`);
    }
    orgId = achadas[0].id; orgNome = achadas[0].name;
  }
  const [devices, saude] = await Promise.all([
    paginar((l, o) => `/v2/organizations/${orgId}/devices?limit=${l}&offset=${o}&getTelemetryData=false`, token, 1500),
    paginar((l, o) => `/v2/device-health?organizationId=${orgId}&limit=${l}&offset=${o}`, token, 1000).catch((e) => ({ erro: e.message }))
  ]);
  return { orgId, orgNome, orgs, devices, saude };
}

// ---------------- MyGeotab ----------------
async function geotab(url, method, params) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`MyGeotab ${method}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}
async function dadosGeotab() {
  const auth = await geotab(GEOTAB, "Authenticate", {
    database: process.env.GEOTAB_DATABASE, userName: process.env.GEOTAB_USER, password: process.env.GEOTAB_PASSWORD
  });
  const servidor = auth.path && auth.path !== "ThisServer" ? `https://${auth.path}/apiv1` : GEOTAB;
  const get = (typeName, extra = {}) => geotab(servidor, "Get", { credentials: auth.credentials, typeName, ...extra });
  const agora = new Date().toISOString();

  // O MyGeotab devolve no máximo 5.000 registros por consulta: os veículos vêm em páginas, ordenados pelo id.
  async function todosVeiculos() {
    const porId = new Map();
    let offset = null;
    for (let volta = 0; volta < 20; volta++) {
      const pagina = await get("Device", {
        search: { fromDate: agora }, resultsLimit: 5000,
        sort: { sortBy: "id", sortDirection: "asc", offset },
        propertySelector: { fields: ["id", "name", "licensePlate", "serialNumber", "groups"], isIncluded: true }
      });
      const antes = porId.size;
      for (const v of pagina) porId.set(v.id, v);
      if (pagina.length < 5000 || porId.size === antes) break;
      offset = pagina[pagina.length - 1].id;
    }
    return [...porId.values()];
  }
  // Status do rastreador só dos veículos que têm câmera, em lotes (ExecuteMultiCall).
  async function statusDe(ids) {
    const out = [], lotes = [];
    for (let i = 0; i < ids.length; i += 150) lotes.push(ids.slice(i, i + 150));
    for (let i = 0; i < lotes.length; i += 4) {
      const res = await Promise.all(lotes.slice(i, i + 4).map((lote) => geotab(servidor, "ExecuteMultiCall", {
        credentials: auth.credentials,
        calls: lote.map((id) => ({ method: "Get", params: { typeName: "DeviceStatusInfo", search: { deviceSearch: { id } },
          propertySelector: { fields: ["device", "dateTime", "isDriving", "isDeviceCommunicating", "speed"], isIncluded: true } } }))
      })));
      for (const r of res) for (const item of r) if (Array.isArray(item) && item[0]) out.push(item[0]);
    }
    return out;
  }
  const [veiculos, grupos] = await Promise.all([
    todosVeiculos(),
    get("Group", { resultsLimit: 50000, propertySelector: { fields: ["id", "name", "children"], isIncluded: true } })
  ]);
  return { veiculos, grupos, statusDe };
}

// ---------------- Junta tudo ----------------
const maisRecente = (...ds) => ds.filter(Boolean).sort().pop() || null;
function statusCamera(d) {
  const s = String(d.status || "").toLowerCase();
  if (s.includes("standby") || s.includes("semi")) return "standby";
  if (s === "online") return d.isSemiOnline === true ? "standby" : "online";
  return "offline";
}

export async function montar(debug = false) {
  const [S, G] = await Promise.all([dadosSurfsight(), dadosGeotab()]);
  const gruposDe = montaGrupos(G.grupos);
  const veicPorId = Object.fromEntries(G.veiculos.map((v) => [v.id, v]));
  const veicPorPlaca = {};
  for (const v of G.veiculos) { const p = limpar(v.licensePlate) || limpar(v.name); if (p && !veicPorPlaca[p]) veicPorPlaca[p] = v; }
  const mapaPorImei = Object.fromEntries(mapa.map(([imei, id, p, cdv, reg, fil]) => [String(imei), { id, p, cdv, reg, fil }]));
  const ignorarSet = new Set((ignorar || []).map(String));
  const saudePorImei = Array.isArray(S.saude) ? Object.fromEntries(S.saude.map((h) => [String(h.imei), h])) : {};

  const achaVeiculo = (d) => {
    const ref = mapaPorImei[String(d.imei || "")];
    return (ref && ref.id && veicPorId[ref.id]) || veicPorPlaca[limpar(d.name)] || (ref && veicPorPlaca[limpar(ref.p)]) || null;
  };
  const idsComCamera = [...new Set(S.devices.map(achaVeiculo).filter(Boolean).map((v) => v.id))];
  const statusPorId = Object.fromEntries((await G.statusDe(idsComCamera)).map((s) => [s.device && s.device.id, s]));

  const rows = [];
  for (const d of S.devices) {
    const imei = String(d.imei || "");
    // Inclui apenas câmeras cadastradas no mapa (as 737 da base PepsiCo)
    if (!imei || ignorarSet.has(imei) || !mapaPorImei[imei]) continue;
    const h = saudePorImei[imei] || {};
    const ref = mapaPorImei[imei];
    const v = achaVeiculo(d);
    const gi = v ? gruposDe((v.groups || []).map((x) => x.id)) : { cdv: "", reg: "", fil: "", ni: false };
    const st = v ? statusPorId[v.id] || {} : {};
    rows.push({
      imei,
      p: (v && (limpar(v.name) || limpar(v.licensePlate))) || (ref && ref.p) || String(d.name || ""),
      u: gi.cdv || (ref && ref.cdv) || "Sem CDV",
      g: gi.reg || (ref && ref.reg) || "Sem regional",
      f: gi.fil || (ref && ref.fil) || "",
      cs: statusCamera(d),
      csb: String(d.status || ""),
      cv: maisRecente(d.lastSeenOnline, h.lastConnectedAt),
      al: (h.alarms || []).map((a) => a.details || a.code).filter(Boolean),
      vinc: !!v,
      ni: gi.ni,
      serie: (v && v.serialNumber) || "",
      gt: st.dateTime || null,
      gc: !!st.isDeviceCommunicating,
      dr: !!st.isDriving,
      sp: Math.round(st.speed || 0)
    });
  }

  const out = { ref: new Date().toISOString(), org: S.orgNome || String(S.orgId), rows, avisos: [] };
  if (!Array.isArray(S.saude)) out.avisos.push("Alarmes de saúde indisponíveis: " + S.saude.erro);
  if (debug) {
    const contar = (arr, f) => arr.reduce((m, x) => { const k = f(x); m[k] = (m[k] || 0) + 1; return m; }, {});
    out.debug = {
      organizacao: S.orgNome || S.orgId,
      organizacoes_visiveis: S.orgs.map((o) => `${o.id}=${o.name}`),
      cameras_surfsight: S.devices.length,
      status_brutos: contar(S.devices, (d) => `${d.status}${d.isSemiOnline ? " (semi)" : ""}`),
      status_no_painel: contar(rows, (r) => r.cs),
      campos_device: S.devices[0] ? Object.keys(S.devices[0]) : [],
      exemplo_device: S.devices[0] || null,
      exemplo_saude: Array.isArray(S.saude) ? S.saude[0] || null : S.saude,
      veiculos_mygeotab: G.veiculos.length,
      rastreadores_lidos: Object.keys(statusPorId).length,
      sem_vinculo_mygeotab: rows.filter((r) => !r.vinc).length,
      sem_cdv: rows.filter((r) => r.u === "Sem CDV").length
    };
  }
  return out;
}

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const faltando = ["SURFSIGHT_EMAIL", "SURFSIGHT_PASSWORD", "GEOTAB_DATABASE", "GEOTAB_USER", "GEOTAB_PASSWORD"].filter((k) => !process.env[k]);
  if (faltando.length) return Response.json({ erro: "Faltam variáveis no Netlify: " + faltando.join(", ") }, { status: 500, headers: CORS });
  const debug = new URL(req.url).searchParams.has("debug");
  try {
    const dados = await montar(debug);
    return Response.json(dados, {
      headers: debug ? { ...CORS, "Cache-Control": "no-store" } : {
        ...CORS,
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Netlify-CDN-Cache-Control": `public, s-maxage=${CACHE_SEGUNDOS}, stale-while-revalidate=86400`
      }
    });
  } catch (e) {
    return Response.json({ erro: "Não foi possível montar o status das câmeras: " + e.message }, { status: 502, headers: CORS });
  }
};

export const config = { path: "/api/cameras" };
