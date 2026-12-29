import "./style.css";
import { Bridge } from "./core/bridge";
import { restoreIntegrations } from "./core/active";
import { syncPollers } from "./integrations";
import { State } from "./core/state";
import { sampleActivity } from "./core/github";
import { sampleWeatherReport } from "./core/weather";
import { loadRecapTurns, sampleRecapTurns, saveRecapTurn } from "./core/recap";
import { Island } from "./island/island";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");

// Dev previews in a plain browser: #overview (mock task), #compact, #github, #weather,
// #plan, #recap, #update, #settings, #quick, #opencodeGo, #opencodeGoEmpty, default expanded empty.
const hash = location.hash.replace(/^#/, "");
if (hash === "overview") State.tasks = ["Claude"];
if (hash === "github") {
  State.githubActivity = sampleActivity();
  State.githubStats = { totalRepos: 12, totalStars: 34 };
  State.githubLoaded = true;
}
if (hash === "plan") {
  State.tasks = ["Claude"];
  State.pendingPlan = {
    id: "preview",
    sessionId: "preview",
    pillId: "Claude",
    projectName: "dump",
    title: "Adicionar heatmap do GitHub na ilha",
    plan:
      "1. Criar comando Rust que consulta as contribuições via GraphQL.\n" +
      "2. Guardar a atividade no estado da ilha.\n" +
      "3. Desenhar a grade de semanas no card verde.\n" +
      "4. Abrir o card ao clicar na pill do GitHub.",
  };
}
if (hash === "recap" && loadRecapTurns().length === 0) {
  for (const turn of sampleRecapTurns()) saveRecapTurn(turn);
}
// Extra browser previews for the design pass: confirm, approval, question, prompt, whatsNew.
if (hash === "confirm") {
  State.tasks = ["Claude"];
  State.pendingAction = {
    id: 1,
    action: { kind: "whatsapp", phone: "", contact: "@maria", message: "Oi! Chego em uns 10 minutos." },
  };
}
if (hash === "approval") {
  State.tasks = ["Claude"];
  State.pendingApproval = {
    id: "preview",
    sessionId: "preview",
    pillId: "Claude",
    tool: "Bash",
    command: "rm -rf node_modules && npm install",
    projectName: "dump",
    queueCount: 0,
  };
}
if (hash === "question") {
  State.tasks = ["Claude"];
  State.pendingQuestion = {
    id: "preview",
    sessionId: "preview",
    pillId: "Claude",
    question: "Prefere manter o layout atual ou migrar para a nova grade?",
    header: "Qual abordagem?",
    options: [{ label: "Manter o layout atual" }, { label: "Migrar para a nova grade" }],
    multiSelect: false,
    projectName: "dump",
  };
}
if (hash === "promptChat") {
  State.tasks = ["Claude"];
  State.chatHistory = [
    { role: "user", text: "manda um oi pro @maria no whatsapp dizendo que chego em 10 min" },
    { role: "assistant", text: 'Enviei "chego em 10 min" para @maria no WhatsApp, em segundo plano.' },
  ];
  State.chatAlert = {
    kind: "ok",
    text: "Mensagem enviada para @maria no WhatsApp, em segundo plano.",
    at: Date.now(),
  };
}
State.view = State.defaultView();

// Integrations connected in an earlier run come back before the island starts,
// so their pollers are live from the first notification.
restoreIntegrations();

const island = new Island(root);

if (!Bridge.available) {
  document.documentElement.classList.add("browser");
  if (hash === "compact") island.fsm.reveal();
  else {
    island.fsm.forceHome();
    if (hash === "weather") {
  State.settings.weatherPlace = JSON.stringify({
    name: "São Paulo",
    region: "SP",
    country: "Brasil",
    latitude: -23.55,
    longitude: -46.63,
  });
  State.weather = sampleWeatherReport();
  island.showWeather();
}
if (hash === "github") island.showGithub();
    if (hash === "plan") island.showPlan();
    if (hash === "recap") island.showRecap();
    if (hash === "update") island.showUpdatePreview();
    if (hash === "settings") island.showSettings();
    if (hash === "quick") island.showQuick();
    if (hash === "opencodeGo") island.showOpencodeGoPreview();
    if (hash === "opencodeGoEmpty") island.showOpencodeGoEmptyPreview();
    if (hash === "whatsNew") island.showWhatsNew();
    if (hash === "prompt") (island as unknown as { setView(v: string): void }).setView("prompt");
    if (hash === "promptChat") (island as unknown as { setView(v: string): void }).setView("prompt");
  }
} else {
  // Native launch: unfold, greet, then fold to the compact pill.
  island.launch();
  // Park the island on the monitor chosen in Configurações (the setting lives
  // in the page's storage, so Rust learns it here, right after boot).
  void Bridge.setIslandDisplay(State.settings.islandDisplay);
  // Start the pollers for the integrations restored from the last run.
  syncPollers();
  // One-time \"what's new\" card after an update.
  // One-time "what's new" card after an update, otherwise the Monday recap.
  if (island.shouldShowWhatsNew()) {
    window.setTimeout(() => island.showWhatsNew(), 2200);
  } else if (island.shouldAutoShowRecap()) {
    window.setTimeout(() => island.showRecap(), 2200);
  } else {
    // Silent launch check: only opens the update card when a newer release exists.
    window.setTimeout(() => void island.checkForUpdate(true), 4500);
  }
}
