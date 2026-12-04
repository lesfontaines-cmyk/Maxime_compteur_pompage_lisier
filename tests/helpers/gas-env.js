// Faux environnement Google Apps Script : exécute google-apps-script/Code.gs
// en Node, avec un tableur en mémoire, des emails interceptés et une horloge
// contrôlable. Imite les comportements de Google Sheets qui comptent pour
// nous (ex. « 01000 » converti en nombre 1000).
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const vm = require("vm");

const CODE_PATH = path.join(__dirname, "..", "..", "google-apps-script", "Code.gs");

// Comme Google Sheets : une chaîne qui ressemble à un nombre devient un nombre.
const coerce = (x) => (typeof x === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(x) ? Number(x) : x);

function makeSheet(name) {
  const rows = [];
  const sheet = {
    name,
    rows,
    hidden: false,
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    getRange(r, c, nr = 1, nc = 1) {
      if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error(`Plage invalide ${r},${c},${nr},${nc}`);
      return {
        getValues() {
          const out = [];
          for (let i = 0; i < nr; i++) {
            const row = [];
            for (let j = 0; j < nc; j++) {
              const v = (rows[r - 1 + i] || [])[c - 1 + j];
              row.push(v === undefined ? "" : v);
            }
            out.push(row);
          }
          return out;
        },
        setValues(v) {
          if (v.length !== nr || v.some((row) => row.length !== nc)) {
            throw new Error("Les dimensions des données ne correspondent pas à la plage");
          }
          for (let i = 0; i < nr; i++) {
            rows[r - 1 + i] = rows[r - 1 + i] || [];
            for (let j = 0; j < nc; j++) rows[r - 1 + i][c - 1 + j] = coerce(v[i][j]);
          }
          return this;
        },
        setValue(x) {
          rows[r - 1] = rows[r - 1] || [];
          rows[r - 1][c - 1] = coerce(x);
          return this;
        },
        getValue() { return this.getValues()[0][0]; },
        setFontWeight() { return this; },
        createTextFinder(t) {
          return {
            matchEntireCell() {
              return {
                findNext() {
                  for (let i = 0; i < nr; i++) if (String((rows[r - 1 + i] || [])[c - 1]) === t) return {};
                  return null;
                },
              };
            },
          };
        },
      };
    },
    appendRow(v) { rows.push(v.map(coerce)); },
    insertColumnBefore(col) { rows.forEach((r) => r.splice(col - 1, 0, "")); },
    setFrozenRows() {},
    hideSheet() { sheet.hidden = true; },
    setColumnWidths() {},
    setColumnWidth() {},
    setName(n) { sheet.name = n; },
  };
  return sheet;
}

/**
 * Crée un environnement neuf. Options :
 *   code  : source à exécuter (défaut : google-apps-script/Code.gs)
 *   now   : date de départ (ms)
 *   from  : autre environnement dont on reprend le tableur, le Drive, les emails
 *           et l'horloge (simule la publication d'une autre version du script
 *           sur les MÊMES données)
 *   mailQuota : emails encore autorisés aujourd'hui (défaut 100, compte gratuit)
 *   driveLatencyMs : durée simulée de chaque lecture de fichier Drive (fait
 *           avancer l'horloge : la vraie lecture d'un PDF prend du temps)
 */
function makeEnv(opts = {}) {
  const source = opts.code || fs.readFileSync(CODE_PATH, "utf8");
  const shared = opts.from ? opts.from.state : null;
  const sheets = shared ? shared.sheets : {};
  const mails = shared ? shared.mails : [];
  const files = shared ? shared.files : [];
  let clock = opts.now || (opts.from ? opts.from.now() : Date.parse("2026-12-04T09:00:00Z"));
  let mailError = null;
  let mailQuota = opts.mailQuota === undefined ? 100 : opts.mailQuota;
  const locks = { taken: 0, held: 0 };
  const driveReads = [];

  const ss = {
    getSheetByName: (n) => Object.values(sheets).find((s) => s.name === n) || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n)),
    getSheets: () => Object.values(sheets),
    getSpreadsheetTimeZone: () => "Europe/Paris",
    getId: () => "SS",
  };
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(clock); }
    static now() { return clock; }
  }
  const ctx = {
    Date: FakeDate, JSON, Math, String, Number, Array, Object, Error, RegExp, console,
    LockService: {
      getScriptLock: () => {
        let mine = false;
        return {
          waitLock() { if (locks.held) throw new Error("Verrou déjà pris (appel imbriqué ?)"); locks.held = 1; locks.taken++; mine = true; },
          releaseLock() { if (mine) { locks.held = 0; mine = false; } },
        };
      },
    },
    SpreadsheetApp: {
      openById: () => ss,
      getActiveSpreadsheet: () => ss,
      getUi: () => { throw new Error("Pas d'interface dans les tests"); },
    },
    ContentService: {
      createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }),
      MimeType: { JSON: "json" },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      computeDigest: (_a, s) =>
        Array.from(crypto.createHash("sha256").update(String(s), "utf8").digest()).map((b) => (b > 127 ? b - 256 : b)),
      getUuid: () => crypto.randomUUID(),
      formatDate: (d) => new RealDate(d).toISOString(),
      base64Decode: (s) => Buffer.from(s, "base64"),
      newBlob: (bytes, type, name) => ({
        bytes, type, name,
        getDataAsString: (cs) => Buffer.from(bytes).toString(/8859|latin/i.test(cs || "") ? "latin1" : "utf8"),
      }),
    },
    MailApp: {
      sendEmail: (m) => {
        if (mailError) throw new Error(mailError);
        if (mailQuota <= 0) throw new Error("Service invoked too many times for one day: email.");
        mailQuota--;
        mails.push(m);
      },
      getRemainingDailyQuota: () => mailQuota,
    },
    Logger: { log() {} },
    DriveApp: {
      getFolderById: () => ({
        createFile: (blob) => {
          files.push(blob);
          const id = "FAKEFILEID" + String(files.length).padStart(4, "0");
          blob.id = id;
          return { getUrl: () => `https://drive.google.com/file/d/${id}/view?usp=drivesdk` };
        },
      }),
      getFileById: (id) => {
        clock += opts.driveLatencyMs || 0;
        driveReads.push(id);
        const f = files.find((b) => b.id === id);
        if (!f) throw new Error("Fichier introuvable : " + id);
        return { getBlob: () => f };
      },
    },
    ScriptApp: { getProjectTriggers: () => [] },
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: "Code.gs" });

  const post = (d) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(d) } }).text);
  const get = () => JSON.parse(ctx.doGet().text);
  const lastMail = () => mails[mails.length - 1];
  const linkOf = (mail) => new URL(mail.htmlBody.match(/href="([^"]+)"/)[1]);
  const usersRow = (email) => {
    const s = ss.getSheetByName("Utilisateurs");
    const H = ctx.USERS_HEADERS;
    const row = s.rows.slice(1).find((r) => String(r[0]).toLowerCase() === email);
    return row ? Object.fromEntries(H.map((h, i) => [h, row[i]])) : null;
  };

  return {
    ctx, ss, sheets, mails, files, post, get, lastMail, linkOf, usersRow, locks, driveReads,
    state: { sheets, mails, files },
    advance(ms) { clock += ms; },
    now: () => clock,
    failMail(msg) { mailError = msg || null; },
    setMailQuota(n) { mailQuota = n; },
  };
}

/** Crée un compte actif (invitation + inscription) et renvoie son jeton de session. */
function createActiveUser(E, email, overrides = {}) {
  const link = new URL(E.ctx.inviteUser(email));
  const r = E.post(Object.assign({
    action: "finalizeSignup", token: link.searchParams.get("signup"), password: "motdepasse",
    nom: "Jean Dupont", raison: "EARL Dupont", adresse: "12 rue des Lilas", codePostal: "38270", ville: "Beaufort",
  }, overrides));
  if (!r.ok) throw new Error("Création du compte impossible : " + JSON.stringify(r));
  return r.token;
}

const MIN = 60e3;
const HOUR = 3600e3;
module.exports = { makeEnv, createActiveUser, CODE_PATH, MIN, HOUR };
