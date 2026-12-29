//! Direct WhatsApp send through the WhatsApp Desktop app (WebView2 CDP).
//!
//! WhatsApp Desktop is a WebView2 host. When it runs with a CDP port
//! (`--remote-debugging-port=9229`), we can talk to the web client that is
//! already logged in and call its own send action — the message goes out in
//! the background without opening, focusing or moving anything on screen.

use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const CDP_HOST: &str = "127.0.0.1";

/// Port WhatsApp Desktop exposes for CDP. `DUMP_WHATSAPP_CDP_PORT` overrides it
/// when 9229 is already taken; the setup script takes the same value as `-Port`.
fn cdp_port() -> u16 {
    std::env::var("DUMP_WHATSAPP_CDP_PORT")
        .ok()
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(9229)
}
const WS_TIMEOUT: Duration = Duration::from_secs(18);
const MAX_FRAME_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectSendResult {
    pub recipient: String,
    pub chat_id: String,
    pub message_id: Option<String>,
    pub ack: Option<i64>,
    pub via: Option<String>,
    #[serde(default)]
    pub confirmed_in_chat: bool,
}

/// A contact candidate resolved inside WhatsApp Web (before asking the user to
/// confirm). `avatar` is a data URL (or empty when the contact has no photo).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaContactCandidate {
    pub chat_id: String,
    pub name: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub is_group: bool,
    #[serde(default)]
    pub score: i64,
}

#[derive(Debug, Deserialize)]
struct CdpTarget {
    #[serde(rename = "type")]
    kind: String,
    url: String,
    #[serde(rename = "webSocketDebuggerUrl")]
    ws_url: Option<String>,
}

/// Send a WhatsApp text through the running WhatsApp Desktop app.
/// Resolves the chat by phone digits or contact name, sends, and waits for the
/// message to show up in the chat with a server ack.
#[tauri::command]
pub async fn whatsapp_send_direct(
    message: String,
    phone: Option<String>,
    contact: Option<String>,
    chat_id: Option<String>,
) -> Result<DirectSendResult, String> {
    let text = message.trim().to_string();
    if text.is_empty() {
        return Err("Mensagem vazia — nada foi enviado.".to_string());
    }
    let digits: String = phone
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    let contact = contact.unwrap_or_default().trim().to_string();
    let chat_id = chat_id.unwrap_or_default().trim().to_string();
    if digits.is_empty() && contact.is_empty() && chat_id.is_empty() {
        return Err("Sem destinatário — nada foi enviado.".to_string());
    }

    let ws_url = find_page_ws().await?;
    let (host, port, path) = parse_ws_url(&ws_url)?;
    let expr = build_send_expression(&text, &digits, &contact, &chat_id);

    let value = tokio::time::timeout(WS_TIMEOUT, ws_evaluate(&host, port, &path, &expr))
        .await
        .map_err(|_| "O WhatsApp demorou demais para responder — confira no app se a mensagem saiu.".to_string())??;

    if value.get("ok").and_then(Value::as_bool) != Some(true) {
        let err = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("O WhatsApp não confirmou o envio.");
        return Err(err.to_string());
    }
    let parsed: DirectSendResult = serde_json::from_value(value)
        .map_err(|e| format!("Resposta inesperada do WhatsApp: {e}"))?;
    Ok(parsed)
}

async fn find_page_ws() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .no_proxy()
        .build()
        .map_err(|e| format!("Falha ao preparar a conexão: {e}"))?;
    let url = format!("http://{CDP_HOST}:{}/json/list", cdp_port());
    let resp = client.get(&url).send().await.map_err(|e| {
        eprintln!("[dump] whatsapp cdp list failed: {e}");
        "O WhatsApp não está com a ponte de envio ativa. Abra o WhatsApp e tente de novo.".to_string()
    })?;
    let targets: Vec<CdpTarget> = resp
        .json()
        .await
        .map_err(|e| format!("Resposta inválida da depuração do WhatsApp: {e}"))?;
    let page = targets
        .iter()
        .find(|t| {
            t.kind == "page"
                && t.url.starts_with("https://web.whatsapp.com")
                && t.ws_url.is_some()
        })
        .ok_or_else(|| "O WhatsApp ainda está carregando — tente confirmar de novo em alguns segundos.".to_string())?;
    Ok(page.ws_url.clone().unwrap_or_default())
}

fn parse_ws_url(url: &str) -> Result<(String, u16, String), String> {
    let rest = url
        .strip_prefix("ws://")
        .ok_or_else(|| "Endereço de depuração do WhatsApp inválido.".to_string())?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port_txt) = hostport
        .rsplit_once(':')
        .ok_or_else(|| "Endereço de depuração do WhatsApp inválido.".to_string())?;
    let port: u16 = port_txt
        .parse()
        .map_err(|_| "Porta de depuração do WhatsApp inválida.".to_string())?;
    let host = host.trim_start_matches('[').trim_end_matches(']').to_string();
    Ok((host, port, path.to_string()))
}

/// The JS evaluated inside WhatsApp Web. `__PHONE__`, `__CONTACT__` and
/// `__TEXT__` are replaced with JSON-encoded strings before sending.
const SEND_JS: &str = r#"(async () => {
  const phone = __PHONE__;
  const contact = __CONTACT__;
  const text = __TEXT__;
  const chatId = __CHAT_ID__;
  const C = window.require('WAWebCollections');
  const S = window.require('WAWebSendTextMsgChatAction');
  let connected = null;
  try {
    const WS = window.require('WAWebSocketModel');
    connected = WS && WS.Socket ? WS.Socket.state : null;
  } catch (e) { connected = 'err:' + String(e && e.message || e); }
  if (connected !== 'CONNECTED') return { ok: false, error: 'O WhatsApp está sem conexão com a internet no momento.' };
  const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const digitsOf = (s) => String(s == null ? '' : s).replace(/\D/g, '');
  const display = (ch) => ch.formattedTitle || ch.name || ch.contact?.name || ch.contact?.shortName || ch.contact?.pushname || ch.id?._serialized || 'contato';
  const chats = C.Chat.getModelsArray();
  let chat = null;
  let via = '';
  if (chatId) {
    const picked = C.Chat.get(chatId);
    if (!picked) return { ok: false, error: 'A conversa escolhida não está mais disponível no WhatsApp.' };
    chat = picked;
    via = 'contact';
  } else if (phone) {
    const digits = digitsOf(phone);
    let matches = chats.filter((ch) => digitsOf(ch.contact?.phoneNumber?._serialized) === digits);
    if (!matches.length && digits.length >= 10 && digits.length <= 11) {
      matches = chats.filter((ch) => digitsOf(ch.contact?.phoneNumber?._serialized).endsWith(digits));
    }
    if (!matches.length) {
      let contacts = C.Contact.getModelsArray().filter((c) => digitsOf(c.phoneNumber?._serialized) === digits);
      if (!contacts.length && digits.length >= 10 && digits.length <= 11) {
        contacts = C.Contact.getModelsArray().filter((c) => digitsOf(c.phoneNumber?._serialized).endsWith(digits));
      }
      for (const c of contacts) {
        const ch = C.Chat.get(c.id?._serialized);
        if (ch && !matches.includes(ch)) matches.push(ch);
      }
    }
    const nonGroup = matches.filter((ch) => !ch.isGroup);
    if (nonGroup.length) matches = nonGroup;
    if (matches.length === 1) { chat = matches[0]; via = 'phone'; }
    else if (matches.length > 1) return { ok: false, error: 'Mais de uma conversa com esse número: ' + matches.slice(0, 3).map(display).join(', ') };
    else return { ok: false, error: 'Não achei uma conversa no WhatsApp com o número ' + digits + '.' };
  } else if (contact) {
    const rawQ = fold(contact);
    if (!rawQ) return { ok: false, error: 'Contato vazio.' };
    // "@maria" matches the contact named "Maria"; "@contato_exemplo" still matches
    // names that literally start with @. Try both spellings, keep the best.
    const qList = [rawQ];
    const stripped = rawQ.replace(/^@+/, '').trim();
    if (stripped && stripped !== rawQ) qList.push(stripped);
    const score = (val, base) => {
      const f = fold(val);
      if (!f) return 99;
      let best = 99;
      for (const q of qList) {
        let sc = 99;
        if (f === q) sc = base;
        else {
          const tokens = f.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
          if (tokens.includes(q)) sc = base + 1;
          else if (f.startsWith(q + ' ') || f.endsWith(' ' + q)) sc = base + 2;
          else if (tokens.some((t) => t.startsWith(q))) sc = base + 3;
        }
        if (sc < best) best = sc;
      }
      return best;
    };
    const candidates = [];
    for (const ch of chats) {
      let best = 99;
      for (const v of [ch.formattedTitle, ch.name, ch.contact?.name, ch.contact?.shortName]) best = Math.min(best, score(v, 0));
      for (const v of [ch.contact?.pushname, ch.contact?.username]) best = Math.min(best, score(v, 4));
      if (best < 99) candidates.push({ ch, score: best });
    }
    if (!candidates.length) return { ok: false, error: 'Não achei o contato "' + contact + '" no WhatsApp.' };
    const min = Math.min.apply(null, candidates.map((c) => c.score));
    let top = candidates.filter((c) => c.score === min);
    if (top.length > 1) {
      const nonGroup = top.filter((c) => !c.ch.isGroup);
      if (nonGroup.length === 1) top = nonGroup;
    }
    if (top.length > 1) return { ok: false, error: 'Mais de um contato combina com "' + contact + '": ' + top.slice(0, 3).map((c) => display(c.ch)).join(', ') + '.' };
    chat = top[0].ch;
    via = 'contact';
  } else {
    return { ok: false, error: 'Sem destinatário.' };
  }
  if (!chat || !chat.id) return { ok: false, error: 'Conversa inválida.' };
  const name = display(chat);
  const getMsgs = () => {
    try { return chat.msgs && chat.msgs.getModelsArray ? chat.msgs.getModelsArray() : (chat.msgs && chat.msgs.models ? chat.msgs.models : []); } catch (e) { return []; }
  };
  const msgKey = (m) => (m && m.id && (m.id._serialized || (typeof m.id.toString === 'function' ? m.id.toString() : null))) || null;
  const before = new Set();
  for (const m of getMsgs()) {
    if (m && m.type === 'chat' && m.body === text) { const k = msgKey(m); if (k) before.add(k); }
  }
  let res = null;
  let sendErr = null;
  try { res = await S.sendTextMsgToChat(chat, text, {}); } catch (e) { sendErr = String(e && e.message || e); }
  if (sendErr && !res) return { ok: false, error: 'Falha ao enviar: ' + sendErr };
  let found = null;
  for (let i = 0; i < 16; i++) {
    const msgs = getMsgs();
    for (let j = msgs.length - 1; j >= 0; j--) {
      const m = msgs[j];
      if (!m || m.type !== 'chat' || m.body !== text) continue;
      const k = msgKey(m);
      const fromMe = m.id && m.id.fromMe === true;
      if (fromMe && k && !before.has(k)) { found = m; break; }
    }
    const resAckNow = res && typeof res.ack === 'number' ? res.ack : 0;
    const foundAck = found && typeof found.ack === 'number' ? found.ack : 0;
    if (found && (foundAck >= 1 || resAckNow >= 1)) break;
    if (found && i >= 2) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const resAck = res && typeof res.ack === 'number' ? res.ack : null;
  const resId = res && res.id ? (res.id._serialized || (typeof res.id.toString === 'function' ? res.id.toString() : String(res.id))) : null;
  const finalId = (found && msgKey(found)) || resId;
  const ack = (found && typeof found.ack === 'number') ? found.ack : resAck;
  if (!found && !res) return { ok: false, error: 'O WhatsApp não confirmou o envio.' };
  return { ok: true, recipient: name, chatId: chat.id._serialized || String(chat.id), via, messageId: finalId, ack: ack, confirmedInChat: !!found };
})()"#;

/// Single-pass placeholder fill: replacements are never rescanned, so a message
/// that literally contains "__CHAT_ID__" cannot be swapped by a later slot.
fn fill(template: &str, slots: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    'outer: while !rest.is_empty() {
        for (name, value) in slots {
            if let Some(after) = rest.strip_prefix(name) {
                out.push_str(value);
                rest = after;
                continue 'outer;
            }
        }
        let ch = rest.chars().next().unwrap_or_default();
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out
}

fn build_send_expression(text: &str, digits: &str, contact: &str, chat_id: &str) -> String {
    let enc = |s: &str| serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string());
    let phone = enc(digits);
    let contact = enc(contact);
    let text = enc(text);
    let chat_id = enc(chat_id);
    fill(
        SEND_JS,
        &[
            ("__PHONE__", &phone),
            ("__CONTACT__", &contact),
            ("__TEXT__", &text),
            ("__CHAT_ID__", &chat_id),
        ],
    )
}

/// Search candidates inside WhatsApp Web (read-only: never sends anything).
/// `__QUERY__` is replaced with a JSON-encoded string. Returns
/// `{ ok, candidates: [{ chatId, name, subtitle, phone, avatarUrl, isGroup, score }] }`.
/// Avatars are not fetched here (the WhatsApp page CSP blocks external fetch);
/// Rust downloads the signed preview URLs and turns them into data URLs.
const SEARCH_JS: &str = r#"(async () => {
  const query = __QUERY__;
  const C = window.require('WAWebCollections');
  let connected = null;
  try {
    const WS = window.require('WAWebSocketModel');
    connected = WS && WS.Socket ? WS.Socket.state : null;
  } catch (e) { connected = 'err:' + String(e && e.message || e); }
  if (connected !== 'CONNECTED') return { ok: false, error: 'O WhatsApp está sem conexão com a internet no momento.' };
  const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const digitsOf = (s) => String(s == null ? '' : s).replace(/\D/g, '');
  const display = (ch) => ch.formattedTitle || ch.name || ch.contact?.name || ch.contact?.shortName || ch.contact?.pushname || ch.id?._serialized || 'contato';
  const rawQ = fold(query);
  if (!rawQ) return { ok: false, error: 'Contato vazio.' };
  const qList = [rawQ];
  const stripped = rawQ.replace(/^@+/, '').trim();
  if (stripped && stripped !== rawQ) qList.push(stripped);
  const score = (val, base) => {
    const f = fold(val);
    if (!f) return 99;
    let best = 99;
    for (const q of qList) {
      let sc = 99;
      if (f === q) sc = base;
      else {
        const tokens = f.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        if (tokens.includes(q)) sc = base + 1;
        else if (f.startsWith(q + ' ') || f.endsWith(' ' + q)) sc = base + 2;
        else if (tokens.some((t) => t.startsWith(q))) sc = base + 3;
      }
      if (sc < best) best = sc;
    }
    return best;
  };
  const chats = C.Chat.getModelsArray();
  const cands = [];
  for (const ch of chats) {
    let best = 99;
    for (const v of [ch.formattedTitle, ch.name, ch.contact?.name, ch.contact?.shortName]) best = Math.min(best, score(v, 0));
    for (const v of [ch.contact?.pushname, ch.contact?.username]) best = Math.min(best, score(v, 4));
    if (best < 99) cands.push({ ch, score: best });
  }
  if (!cands.length) return { ok: true, candidates: [] };
  const min = Math.min.apply(null, cands.map((c) => c.score));
  let picked;
  if (min <= 1) picked = cands.filter((c) => c.score === min);
  else picked = cands.filter((c) => c.score <= min + 2).sort((a, b) => a.score - b.score);
  // People before groups when both match; keep the best score order.
  const people = picked.filter((c) => !c.ch.isGroup);
  if (people.length) picked = people.concat(picked.filter((c) => c.ch.isGroup));
  picked = picked.slice(0, 8);
  const out = [];
  const seen = new Set();
  for (const { ch, score: sc } of picked) {
    const id = ch.id && ch.id._serialized ? String(ch.id._serialized) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = String(display(ch) || 'contato');
    const contact = ch.contact || {};
    const nameFold = fold(name);
    const push = contact.pushname ? String(contact.pushname) : '';
    const shortName = contact.shortName ? String(contact.shortName) : '';
    const phone = digitsOf(contact.phoneNumber && contact.phoneNumber._serialized ? contact.phoneNumber._serialized : '');
    let subtitle = '';
    if (push && fold(push) !== nameFold) subtitle = push;
    else if (shortName && fold(shortName) !== nameFold) subtitle = shortName;
    let avatarUrl = '';
    try {
      const ppt = C.ProfilePicThumb && C.ProfilePicThumb.get(id);
      if (ppt) avatarUrl = String(ppt.previewEurl || ppt.eurl || '');
    } catch (e) { avatarUrl = ''; }
    out.push({ chatId: id, name, subtitle, phone, avatarUrl, isGroup: !!ch.isGroup, score: sc });
  }
  return { ok: true, candidates: out };
})()"#;

async fn fetch_avatar_data_url(client: &reqwest::Client, url: &str) -> String {
    if !url.starts_with("https://") {
        return String::new();
    }
    match client.get(url).send().await {
        Ok(resp) if resp.status().is_success() => match resp.bytes().await {
            Ok(bytes) if !bytes.is_empty() && bytes.len() <= 120_000 => {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                format!("data:image/jpeg;base64,{b64}")
            }
            _ => String::new(),
        },
        _ => String::new(),
    }
}

/// Resolve contact name/tag candidates before asking the user to confirm.
/// Read-only on WhatsApp: just searches chats and downloads profile thumbs.
#[tauri::command]
pub async fn whatsapp_search_contacts(query: String) -> Result<Vec<WaContactCandidate>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Err("Contato vazio.".to_string());
    }
    let ws_url = find_page_ws().await?;
    let (host, port, path) = parse_ws_url(&ws_url)?;
    let q_json = serde_json::to_string(&q).unwrap_or_else(|_| "\"\"".to_string());
    let expr = SEARCH_JS.replace("__QUERY__", &q_json);
    let value = tokio::time::timeout(WS_TIMEOUT, ws_evaluate(&host, port, &path, &expr))
        .await
        .map_err(|_| "O WhatsApp demorou demais para procurar o contato.".to_string())??;
    if value.get("ok").and_then(Value::as_bool) != Some(true) {
        let err = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Não consegui procurar o contato no WhatsApp.");
        return Err(err.to_string());
    }
    let mut list: Vec<WaContactCandidate> = serde_json::from_value(
        value.get("candidates").cloned().unwrap_or_else(|| json!([])),
    )
    .map_err(|e| format!("Resposta inesperada do WhatsApp: {e}"))?;
    if list.iter().any(|c| c.avatar_url.as_deref().is_some_and(|u| !u.is_empty())) {
        if let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
        {
            let mut handles = Vec::new();
            for c in list.iter() {
                let url = c.avatar_url.clone().unwrap_or_default();
                let cl = client.clone();
                handles.push(tokio::spawn(async move { fetch_avatar_data_url(&cl, &url).await }));
            }
            for (i, h) in handles.into_iter().enumerate() {
                if let Ok(data) = h.await {
                    if !data.is_empty() {
                        list[i].avatar = data;
                    }
                }
            }
        }
    }
    Ok(list)
}

async fn ws_evaluate(host: &str, port: u16, path: &str, expr: &str) -> Result<Value, String> {
    let mut stream = TcpStream::connect((host, port))
        .await
        .map_err(|e| format!("Não consegui falar com o WhatsApp ({e})."))?;
    let key = base64::engine::general_purpose::STANDARD.encode(uuid::Uuid::new_v4().as_bytes());
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|e| format!("Falha ao abrir a conexão com o WhatsApp: {e}"))?;

    // Read the HTTP upgrade response byte by byte so no frame bytes are lost.
    let mut head: Vec<u8> = Vec::with_capacity(512);
    let mut one = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        let n = stream
            .read(&mut one)
            .await
            .map_err(|e| format!("Falha ao ler o handshake do WhatsApp: {e}"))?;
        if n == 0 {
            return Err("O WhatsApp encerrou a conexão antes do handshake.".to_string());
        }
        head.push(one[0]);
        if head.len() > 16 * 1024 {
            return Err("Handshake inválido do WhatsApp.".to_string());
        }
    }
    let head_txt = String::from_utf8_lossy(&head);
    let status = head_txt.lines().next().unwrap_or("");
    if !status.contains(" 101") {
        return Err(format!("O WhatsApp recusou a conexão de envio ({status})."));
    }

    let payload = json!({
        "id": 1,
        "method": "Runtime.evaluate",
        "params": {
            "expression": expr,
            "awaitPromise": true,
            "returnByValue": true,
            "userGesture": false
        }
    })
    .to_string();
    ws_send_frame(&mut stream, 0x1, payload.as_bytes()).await?;

    let mut fragments: Vec<u8> = Vec::new();
    loop {
        let frame = ws_read_frame(&mut stream).await?;
        match frame.opcode {
            0x9 => {
                // Ping → Pong with the same payload.
                ws_send_frame(&mut stream, 0xA, &frame.data).await?;
            }
            0xA => {}
            0x8 => return Err("O WhatsApp encerrou a conexão de envio.".to_string()),
            0x1 | 0x2 | 0x0 => {
                if frame.opcode != 0x0 {
                    fragments.clear();
                }
                fragments.extend_from_slice(&frame.data);
                if !frame.fin {
                    continue;
                }
                let text = String::from_utf8_lossy(&fragments);
                if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                    if msg.get("id").and_then(Value::as_i64) == Some(1) {
                        if let Some(err) = msg.get("error") {
                            return Err(format!("Erro de depuração do WhatsApp: {err}"));
                        }
                        let result = msg.get("result").cloned().unwrap_or(Value::Null);
                        if let Some(ex) = result.get("exceptionDetails") {
                            let desc = ex
                                .get("exception")
                                .and_then(|e| e.get("description"))
                                .and_then(Value::as_str)
                                .or_else(|| ex.get("text").and_then(Value::as_str))
                                .unwrap_or("erro interno no WhatsApp Web");
                            eprintln!("[dump] whatsapp js exception: {desc}");
                            return Err("O WhatsApp Web retornou um erro ao preparar o envio.".to_string());
                        }
                        return Ok(result
                            .get("result")
                            .and_then(|r| r.get("value"))
                            .cloned()
                            .unwrap_or(Value::Null));
                    }
                }
            }
            _ => {}
        }
    }
}

struct WsFrame {
    fin: bool,
    opcode: u8,
    data: Vec<u8>,
}

async fn ws_read_frame(stream: &mut TcpStream) -> Result<WsFrame, String> {
    let mut h = [0u8; 2];
    stream
        .read_exact(&mut h)
        .await
        .map_err(|e| format!("Conexão com o WhatsApp interrompida: {e}"))?;
    let fin = h[0] & 0x80 != 0;
    let opcode = h[0] & 0x0f;
    let masked = h[1] & 0x80 != 0;
    let mut len = (h[1] & 0x7f) as u64;
    if len == 126 {
        let mut b = [0u8; 2];
        stream.read_exact(&mut b).await.map_err(ws_io_err)?;
        len = u16::from_be_bytes(b) as u64;
    } else if len == 127 {
        let mut b = [0u8; 8];
        stream.read_exact(&mut b).await.map_err(ws_io_err)?;
        len = u64::from_be_bytes(b);
    }
    if len > MAX_FRAME_BYTES {
        return Err("Resposta grande demais do WhatsApp.".to_string());
    }
    let mask = if masked {
        let mut m = [0u8; 4];
        stream.read_exact(&mut m).await.map_err(ws_io_err)?;
        Some(m)
    } else {
        None
    };
    let mut data = vec![0u8; len as usize];
    stream.read_exact(&mut data).await.map_err(ws_io_err)?;
    if let Some(m) = mask {
        for (i, b) in data.iter_mut().enumerate() {
            *b ^= m[i % 4];
        }
    }
    Ok(WsFrame { fin, opcode, data })
}

async fn ws_send_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> Result<(), String> {
    let mask_src = *uuid::Uuid::new_v4().as_bytes();
    let mask = [mask_src[0], mask_src[1], mask_src[2], mask_src[3]];
    let mut out = Vec::with_capacity(14 + payload.len());
    out.push(0x80 | (opcode & 0x0f));
    let len = payload.len();
    if len < 126 {
        out.push(0x80 | len as u8);
    } else if len <= u16::MAX as usize {
        out.push(0x80 | 126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    for (i, b) in payload.iter().enumerate() {
        out.push(b ^ mask[i % 4]);
    }
    stream
        .write_all(&out)
        .await
        .map_err(|e| format!("Falha ao enviar para o WhatsApp: {e}"))?;
    stream.flush().await.map_err(ws_io_err)
}

fn ws_io_err(e: std::io::Error) -> String {
    format!("Conexão com o WhatsApp interrompida: {e}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholders_in_the_message_are_not_rescanned() {
        let out = build_send_expression(
            "manda __CHAT_ID__ e __PHONE__",
            "5511999990000",
            "maria",
            "abc@s.whatsapp.net",
        );
        // The real slots are filled exactly once...
        assert_eq!(out.matches("\"abc@s.whatsapp.net\"").count(), 1);
        assert_eq!(out.matches("\"5511999990000\"").count(), 1);
        // ...and the literal placeholders typed by the user survive untouched.
        assert!(out.contains("__CHAT_ID__"));
        assert!(out.contains("__PHONE__"));
    }

    #[test]
    fn every_template_slot_is_filled() {
        let out = build_send_expression("oi", "55", "contato", "chat");
        for p in ["__PHONE__", "__CONTACT__", "__TEXT__", "__CHAT_ID__"] {
            assert!(!out.contains(p), "slot {p} not filled");
        }
    }
}
