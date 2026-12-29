"use strict";

const $ = id => document.getElementById(id);
const config = window.MEAL_CONFIG || {};
const ready = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config.supabaseUrl || "") &&
  typeof config.publishableKey === "string" && !!config.publishableKey.trim();
const demo = new URLSearchParams(location.search).get("demo") === "1";
let accessCode = "";
let model = null;
const demoData = {
  intro: "Wir freuen uns riesig über ein warmes Essen und ein bisschen Unterstützung in der ersten Zeit. Danke fürs Mitkochen!",
  wishes: [
    {
      "title": "Gemüselasagne",
      "detail": "Zum Beispiel mit Spinat, Tomaten und Gemüse – gerne auch zum Einfrieren."
    },
    {
      "title": "Linsencurry",
      "detail": "Ein mildes Curry mit Reis wäre wunderbar."
    },
    {
      "title": "Suppen und Eintöpfe",
      "detail": "Am liebsten etwas Wärmendes, das wir unkompliziert aufwärmen können."
    },
    {
      "title": "Aufläufe",
      "detail": "Herzhafte Aufläufe in einer ofenfesten Form."
    }
  ],
  notes: "Beispielwünsche für die Vorschau – die tatsächlichen Wünsche verwaltet ihr in Supabase.",
  contributions: []
};

function setStatus(id, text, kind = "") {
  const box = $(id);
  box.textContent = text;
  box.className = "status" + (kind ? " " + kind : "");
}
function displayDate(value) {
  if (!value) return "Datum noch offen";
  const date = new Date(value + "T12:00:00");
  return Number.isNaN(date.getTime()) ? "Datum noch offen" : new Intl.DateTimeFormat("de-DE", { weekday:"short", day:"numeric", month:"long", year:"numeric" }).format(date);
}
function fragmentText(tag, className, value) {
  const elem = document.createElement(tag);
  elem.className = className;
  elem.textContent = value;
  return elem;
}
// Die Datenbank liefert nur Dateinamen, niemals beliebige externe URLs.
function recipeLink(filename, title) {
  if (typeof filename !== "string" ||
      filename !== filename.trim() ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}\.(?:pdf|png|jpe?g)$/i.test(filename)) return null;
  const format = filename.slice(filename.lastIndexOf(".") + 1).toUpperCase();
  const link = fragmentText("a", "recipe-link", "Rezept als " + format + " öffnen ↗");
  // Relativ zum Projektpfad: funktioniert auch in GitHub-Pages-Unterverzeichnissen.
  link.href = "./rezepte/" + encodeURIComponent(filename);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.referrerPolicy = "no-referrer";
  link.setAttribute("aria-label", "Rezept für " + title + " als " + format + " öffnen (neuer Tab)");
  return link;
}
function render() {
  $("intro").textContent = model.intro || "";
  const wishes = $("wishes-list");
  wishes.replaceChildren();
  for (const wish of model.wishes || []) {
    const item = document.createElement("li");
    const content = document.createElement("div");
    content.className = "wish-text";
    content.append(fragmentText("p", "wish-title", wish.title));
    content.append(fragmentText("p", "wish-detail", wish.detail));
    const recipe = recipeLink(wish.recipe_file ?? wish.recipe_pdf, wish.title);
    if (recipe) content.append(recipe);
    item.append(content);
    wishes.append(item);
  }
  if (!wishes.children.length) wishes.append(fragmentText("li", "", "Wir freuen uns über eure Vorschläge."));
  $("notes").textContent = model.notes || "";
  $("notes").hidden = !model.notes;
  const items = (model.contributions || []).slice().sort((a,b) => {
    return (a.meal_date || "9999-12-31").localeCompare(b.meal_date || "9999-12-31") ||
      (a.created_at || "").localeCompare(b.created_at || "");
  });
  $("count").textContent = items.length ? items.length + (items.length === 1 ? " Essensbeitrag" : " Essensbeiträge") : "";
  const list = $("contribution-list");
  list.replaceChildren();
  if (!items.length) {
    list.append(fragmentText("p", "empty", "Noch keine Beiträge. Vielleicht möchtest du den ersten eintragen?"));
    return;
  }
  for (const item of items) {
    const el = document.createElement("article");
    el.className = "meal";
    el.append(fragmentText("span", "date", displayDate(item.meal_date)));
    el.append(fragmentText("p", "dish", item.dish));
    el.append(fragmentText("p", "meta", "Von " + item.given_name + (item.portions ? " · " + item.portions + " Portionen" : "")));
    if (item.message) el.append(fragmentText("p", "message", item.message));
    list.append(el);
  }
}
function openPlan() {
  $("access").hidden = true;
  $("plan").hidden = false;
  $("logout").hidden = demo;
  $("demo-notice").hidden = !demo;
  $("refresh").hidden = demo;
  render();
}
function closePlan() {
  accessCode = "";
  model = null;
  try { sessionStorage.removeItem("meal-access-code"); } catch {}
  $("plan").hidden = true;
  $("access").hidden = false;
  $("logout").hidden = true;
  $("code").value = "";
  $("contribution-form").reset();
  syncReminderFields();
  setStatus("access-status", "");
  setStatus("form-status", "");
  setStatus("list-status", "");
}
async function rpc(name, data) {
  const url = config.supabaseUrl.replace(/\/$/, "") + "/rest/v1/rpc/" + name;
  const headers = { apikey: config.publishableKey.trim(), "Content-Type": "application/json" };
  // Alte anon-Keys sind JWTs; moderne Publishable-Keys werden nur als apikey gesendet.
  if (config.publishableKey.split(".").length === 3) headers.Authorization = "Bearer " + config.publishableKey.trim();
  const response = await fetch(url, { method:"POST", headers, body:JSON.stringify(data), cache:"no-store" });
  if (!response.ok) {
    let details = {};
    try { details = await response.json(); } catch {}
    const error = new Error("Serverfehler");
    error.code = details.code;
    throw error;
  }
  return response.json();
}
function errorText(error) {
  if (error.code === "28000" || error.code === "42501") return "Der Einladungscode ist ungültig oder der Plan ist noch nicht freigeschaltet.";
  if (error.code === "22023" || error.code === "23514" || error.code === "23502") return "Bitte überprüfe deine Angaben.";
  if (error.code === "23505") return "Dieser Beitrag wurde bereits gespeichert.";
  return "Der Plan ist derzeit nicht erreichbar. Bitte versuche es später erneut.";
}
async function load(code) {
  if (!ready) throw new Error("Nicht konfiguriert");
  const result = await rpc("meal_get", { p_code: code });
  if (!result || !Array.isArray(result.wishes) || !Array.isArray(result.contributions)) throw new Error("Ungültige Antwort");
  model = result;
}
$("access-form").addEventListener("submit", async e => {
  e.preventDefault();
  if (!ready) {
    setStatus("access-status", "Diese Seite ist noch nicht mit der gemeinsamen Datenbank verbunden.", "error");
    return;
  }
  const code = $("code").value.trim();
  const button = $("access-form").querySelector("button");
  button.disabled = true;
  setStatus("access-status", "Plan wird geladen …");
  try {
    await load(code);
    accessCode = code;
    try { sessionStorage.setItem("meal-access-code", code); } catch {}
    $("code").value = "";
    setStatus("access-status", "");
    openPlan();
  } catch (error) { setStatus("access-status", errorText(error), "error"); }
  finally { button.disabled = false; }
});
// Das freiwillige E-Mail-Feld wird nur bei ausdrücklicher Auswahl verwendet.
function syncReminderFields() {
  const wantsReminder = $("reminder-consent").checked;
  $("reminder-contact").hidden = !wantsReminder;
  $("reminder-email").disabled = !wantsReminder;
  $("reminder-email").required = wantsReminder;
  $("date").required = wantsReminder;
  if (!wantsReminder) $("reminder-email").value = "";
}
$("reminder-consent").addEventListener("change", syncReminderFields);
syncReminderFields();

$("contribution-form").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const fields = new FormData(form);
  const wantsReminder = $("reminder-consent").checked;
  const reminderEmail = wantsReminder ? String(fields.get("reminder-email") || "").trim() : null;
  const item = {
    given_name: String(fields.get("name") || "").trim(),
    dish: String(fields.get("dish") || "").trim(),
    meal_date: fields.get("date") || null,
    portions: fields.get("portions") ? Number(fields.get("portions")) : null,
    message: String(fields.get("message") || "").trim() || null,
  };
  if (!item.given_name || !item.dish) {
    setStatus("form-status", "Bitte gib deinen Vornamen und ein Gericht ein.", "error");
    return;
  }
  if (wantsReminder && (!item.meal_date || !reminderEmail)) {
    setStatus("form-status", "Für eine E-Mail-Erinnerung benötigen wir ein Datum und deine E-Mail-Adresse.", "error");
    return;
  }
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  setStatus("form-status", "Beitrag wird eingetragen …");
  try {
    if (demo) {
      model.contributions.push({ ...item, created_at:new Date().toISOString() });
    } else {
      const updated = await rpc("meal_add_with_reminder", { p_code:accessCode, p_given_name:item.given_name, p_dish:item.dish,
        p_meal_date:item.meal_date, p_portions:item.portions, p_message:item.message,
        p_reminder_email:reminderEmail, p_reminder_consent:wantsReminder });
      if (!updated || !Array.isArray(updated.wishes) || !Array.isArray(updated.contributions)) throw new Error("Ungültige Antwort");
      model = updated;
    }
    form.reset();
    syncReminderFields();
    render();
    setStatus("form-status", demo ? "In der Vorschau eingetragen – nicht dauerhaft gespeichert." : "Danke! Dein Essensbeitrag ist eingetragen.", "success");
  } catch (error) { setStatus("form-status", errorText(error), "error"); }
  finally { button.disabled = false; }
});
$("refresh").addEventListener("click", async () => {
  $("refresh").disabled = true;
  setStatus("list-status", "Wird aktualisiert …");
  try { await load(accessCode); render(); setStatus("list-status", ""); }
  catch (error) { setStatus("list-status", errorText(error), "error"); }
  finally { $("refresh").disabled = false; }
});
$("logout").addEventListener("click", closePlan);

// Einladungslinks verwenden einen URL-Fragmentparameter (#code=...).
// Er wird nicht an den GitHub-Pages-Webserver gesendet.
function readInvitationLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has("code")) return null;
  const code = (params.get("code") || "").trim();
  // Den Code nach dem Einlesen aus der sichtbaren URL entfernen.
  try { history.replaceState(null, "", location.pathname + location.search); } catch {}
  return code;
}

const linkCode = readInvitationLink();
if (demo) {
  model = structuredClone(demoData);
  openPlan();
} else if (!ready) {
  setStatus("access-status", "Der gemeinsame Plan wird gerade eingerichtet.", "error");
} else {
  let initialCode = "";
  if (linkCode !== null) {
    // Ein expliziter Einladungslink hat Vorrang vor früheren Anmeldungen.
    try { sessionStorage.removeItem("meal-access-code"); } catch {}
    initialCode = linkCode;
  } else {
    try { initialCode = sessionStorage.getItem("meal-access-code") || ""; } catch {}
  }
  if (initialCode) {
    $("code").value = initialCode;
    $("access-form").requestSubmit();
  }
}
