// index.js
import Bolt from "@slack/bolt";
const { App } = Bolt;
import dayjs from "dayjs";
import "dotenv/config"; // lê .env
import http from "http";

// ====== Utils ======
async function resolveTargetChannel(client, userId, privateMetadata) {
  if (process.env.TRIGGER_CHANNEL_ID && /^[CG][A-Z0-9]+$/.test(process.env.TRIGGER_CHANNEL_ID)) {
    return process.env.TRIGGER_CHANNEL_ID;
  }
  const maybe = (privateMetadata || "").trim();
  if (/^[CG][A-Z0-9]+$/.test(maybe)) return maybe;
  const im = await client.conversations.open({ users: userId });
  return im.channel.id;
}

async function getSlackDisplayName(client, userId) {
  const info = await client.users.info({ user: userId });
  return (
    info.user?.profile?.display_name ||
    info.user?.profile?.real_name ||
    info.user?.name ||
    userId
  );
}

// 🔧 Normalização do CÓDIGO: para MAIÚSCULO (sem afetar OBS/descrições)
function normalizeCodigo(cod) {
  return (cod || "")
    .normalize("NFKC")   // normaliza caracteres Unicode
    .toUpperCase()       // MAIÚSCULO
    .trim();
}

/** Parse da lista "COD;QTD;OBS" */
function parseItens(itensRaw) {
  const linhas = (itensRaw || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const itens = [];
  const erros = [];

  for (const l of linhas) {
    const [codIn, qtdStr, obs] = l.split(";").map((s) => (s ?? "").trim());

    // 🔧 aplica normalização APENAS no código
    const cod = normalizeCodigo(codIn);

    const qtd = Number((qtdStr || "").replace(",", "."));
    if (!cod || !qtd || isNaN(qtd) || qtd <= 0) {
      erros.push(`Linha inválida: "${l}" (use CODIGO;QTD;OBS)`);
      continue;
    }
    itens.push({ cod, qtd, obs: obs || "" });
  }

  return { itens, erros };
}

function parseQuery_(text) {
  // Ex: "sensor", ou "sensor p=2"
  const m = text.match(/\bp=(\d+)\b/i);
  const page = m ? Math.max(1, parseInt(m[1], 10)) : 1;
  const q = text.replace(/\bp=\d+\b/i, "").trim();
  return { q, page };
}

function blocksFromResults_(q, payload) {
  const { itens = [], total = 0, page = 1, perPage = 10 } = payload || {};
  const blocks = [];

  // formatação BRL
  const fmtBRL = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    maximumFractionDigits: 2
  });

  // helper de padding (corta com "…" se passar do tamanho)
  const pad = (str, len) => {
    const s = String(str ?? "");
    if (s.length > len) return s.slice(0, Math.max(0, len - 1)) + "…";
    return s.padEnd(len, " ");
  };

  blocks.push({
    type: "section",
    text: { type: "mrkdwn", text: `*Resultados para:* \`${q}\`  •  ${total} encontrado(s)` },
  });
  blocks.push({ type: "divider" });

  if (!itens.length) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: "_Nada encontrado._" } });
    return blocks;
  }

  // defina larguras pensando em até ~10 itens por página
  const W_COD  = 12;
  const W_DESC = 40;
  const W_PV   = 14;

  const header =
    pad("CÓDIGO", W_COD) + "  " +
    pad("DESCRIÇÃO", W_DESC) + "  " +
    pad("PREÇO DE VENDA", W_PV);

  const lines = itens.map(it => {
    const pv = (it.precoVenda !== null && it.precoVenda !== undefined && it.precoVenda !== "")
      ? fmtBRL.format(Number(it.precoVenda))
      : "-";
    return (
      pad(it.codigo || "-", W_COD) + "  " +
      pad(it.descricao || "-", W_DESC) + "  " +
      pad(pv, W_PV)
    );
  });

  const table = "```" + header + "\n" + lines.join("\n") + "```";

  blocks.push({
    type: "section",
    text: { type: "mrkdwn", text: table }
  });

  const maxPage = Math.max(1, Math.ceil(total / perPage));
  if (maxPage > 1) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `Página ${page}/${maxPage}. Dica: use \`/pesquisarpeca ${q} p=${page + 1}\`` }],
    });
  }

  return blocks;
}

/** Monta objeto do pedido a partir do modal (sem side-effects) */
function buildPedidoFromView(view, userCtx) {
  const proj = view.state.values.proj?.value?.value?.trim() || "";
  const obsGeral = view.state.values.obs?.value?.value?.trim() || "";
  const itensRaw = view.state.values.itens?.value?.value || "";

  const { itens, erros } = parseItens(itensRaw); // 🔧 códigos já vêm normalizados aqui
  if (itens.length === 0) {
    return { erros: erros.length ? erros : ["Nenhum item válido informado."] };
  }

  const reqId = `REQ-${dayjs().format("YYYYMMDD-HHmmss")}`;

  const pedido = {
    reqId,
    userId: userCtx.userId,
    userName: userCtx.userName,
    destino: proj,             // nome do projeto/máquina visível
    projetoNome: proj,         // será usado no GAS para resolver codproj pela API do OMIE
    obsGeral,
    itens,
    channelId: userCtx.channelId,
  };

  return { pedido };
}

/** Único ponto que chama o Apps Script; op dita o comportamento (pedido/aprovar/reservar/entrada/etc.) */
async function postToAppsScript(op, body) {
  const payload = {
    secret: process.env.SHARED_SECRET,
    op,
    ...body,
  };

  const resp = await fetch(process.env.APPSCRIPT_WEBAPP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = await resp.json();
  return data; // esperado: { ok, resumo?, urlPlanilha?, mensagemErro?, numeroRequisicao? }
}

// ====== ENV ======
const {
  SLACK_BOT_TOKEN,
  SLACK_APP_TOKEN,
  APPSCRIPT_WEBAPP_URL, // ex.: https://script.google.com/macros/s/AKfycb.../exec
  SHARED_SECRET,
  STOCK_CREATOR_USER_ID, // responsável por cadastros (pingado no /criacao)
} = process.env;

console.log("ENV check:", {
  hasBot: !!process.env.SLACK_BOT_TOKEN,
  hasApp: !!process.env.SLACK_APP_TOKEN,
  hasUrl: !!process.env.APPSCRIPT_WEBAPP_URL,
  hasSecret: !!process.env.SHARED_SECRET,
  hasCreator: !!process.env.STOCK_CREATOR_USER_ID,
});

if (!SLACK_BOT_TOKEN || !SLACK_APP_TOKEN || !APPSCRIPT_WEBAPP_URL || !SHARED_SECRET || !STOCK_CREATOR_USER_ID) {
  console.error("Faltam variáveis no .env (SLACK_BOT_TOKEN, SLACK_APP_TOKEN, APPSCRIPT_WEBAPP_URL, SHARED_SECRET, STOCK_CREATOR_USER_ID).");
  process.exit(1);
}

// ====== Slack (Socket Mode) ======
const app = new App({
  token: SLACK_BOT_TOKEN,
  appToken: SLACK_APP_TOKEN,
  socketMode: true,
});

// /pesquisarpeca
app.command("/pesquisarpeca", async ({ ack, body, respond }) => {
  await ack();

  const { q, page } = parseQuery_(body.text || "");
  if (!q) {
    return respond({
      response_type: "ephemeral",
      text: "Use assim: `/pesquisarpeca <termo>`  (ex: `/pesquisarpeca sensor` ou `/pesquisarpeca sensor p=2`)",
    });
  }

  try {
    const data = await postToAppsScript("pesquisar", { q, page, perPage: 10 });
    if (!data?.ok) {
      return respond({
        response_type: "ephemeral",
        text: `Falha na pesquisa: ${data?.mensagemErro || "Erro desconhecido"}`,
      });
    }

    return respond({ response_type: "ephemeral", blocks: blocksFromResults_(q, data) });
  } catch (e) {
    return respond({ response_type: "ephemeral", text: `Erro ao pesquisar: ${e.message}` });
  }
});

// =========================
/* /pedirpeca → abre modal */
// =========================
app.command("/pedirpeca", async ({ ack, body, client, logger }) => {
  await ack();
  try {
    await client.views.open({
      trigger_id: body.trigger_id,
      view: {
        type: "modal",
        callback_id: "pedido_submit",
        title: { type: "plain_text", text: "Requisição de Peças" },
        submit: { type: "plain_text", text: "Enviar" },
        close: { type: "plain_text", text: "Cancelar" },
        private_metadata: body.channel_id,
        blocks: [
          {
            type: "input",
            block_id: "proj",
            label: { type: "plain_text", text: "Projeto/Máquina (Destino)" },
            element: {
              type: "plain_text_input",
              action_id: "value",
              placeholder: { type: "plain_text", text: "Ex.: ROMI D800 / Cliente X" },
            },
          },
          {
            type: "input",
            optional: true,
            block_id: "obs",
            label: { type: "plain_text", text: "Observações gerais" },
            element: { type: "plain_text_input", action_id: "value", multiline: true },
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text:
                "*Itens (um por linha)*\n`CODIGO;QTD;OBS opcional`\n" +
                "Ex.: `ABC123;2`  ou  `XYZ9;1;lado direito`",
            },
          },
          {
            type: "input",
            block_id: "itens",
            label: { type: "plain_text", text: "Lista de itens" },
            element: {
              type: "plain_text_input",
              action_id: "value",
              multiline: true,
              placeholder: { type: "plain_text", text: "ABC123;2\nXYZ9;1;urgente" },
            },
          },
        ],
      },
    });
  } catch (e) {
    logger.error(e);
  }
});

// ========================================
/* Submit do modal /pedirpeca */
// ========================================
app.view("pedido_submit", async ({ ack, body, view, client, logger }) => {
  await ack();

  try {
    const userId = body.user.id;
    const userName = await getSlackDisplayName(client, userId);
    const channelId = view.private_metadata || body.user.id;

    const { pedido, erros } = buildPedidoFromView(view, { userId, userName, channelId });
    if (!pedido) {
      await client.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text: erros && erros.length ? `Erros:\n• ${erros.join("\n• ")}` : "Dados inválidos."
      });
      return;
    }

    // 1) Valida e, se faltar, já requisita no OMIE
    const data = await postToAppsScript("pedido", {
      ...pedido,
      projetoNome: pedido.projetoNome,
      requisitarSeFaltar: true
    });

    if (!data?.ok) {
      await client.chat.postEphemeral({
        channel: channelId, user: userId,
        text: `Falha ao registrar: ${data?.mensagemErro || "erro desconhecido"}`
      });
      return;
    }

    const textoBase =
      `*Requisição:* ${pedido.reqId}\n` +
      `*Solicitante:* <@${pedido.userId}>\n` +
      (pedido.destino ? `*Destino:* ${pedido.destino}\n` : "") +
      (pedido.obsGeral ? `*Obs:* ${pedido.obsGeral}\n` : "") +
      (data.numeroRequisicao ? `*Requisição OMIE:* #${data.numeroRequisicao}\n` : "") +
      (data.resumo?.length ? `\n*Resultado:*\n• ${data.resumo.join("\n• ")}\n\n` : "\n") +
      (data.urlPlanilha ? `*Planilha:* ${data.urlPlanilha}` : "");

    const parentMsg = await client.chat.postMessage({
      channel: channelId,
      text: "Requisição registrada",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Requisição de peças registrada" } },
        { type: "section", text: { type: "mrkdwn", text: textoBase } },
        ...(data.urlPlanilha
          ? [{
              type: "actions",
              block_id: "acoes_pedido_main",
              elements: [
                { type: "button", text: { type: "plain_text", text: "Abrir Movimentações" }, url: data.urlPlanilha }
              ]
            }]
          : []),
      ],
    });

    const parentTs = parentMsg.ts;

    const itensOkByList = Array.isArray(data?.itens)
      ? data.itens.every(it => it?.disponivel === true || it?.qtdOk === true)
      : false;

    const podeMostrarAcoes = (data?.temEstoque === true) || (data?.podeAprovar === true) || itensOkByList;

    if (podeMostrarAcoes) {
      const pedidoCompact = JSON.stringify(pedido); // atenção ao limite ~2KB

      await client.chat.postMessage({
        channel: channelId,
        thread_ts: parentTs,
        text: `Ações para ${pedido.reqId}`,
        reply_broadcast: true,
        blocks: [
          {
            type: "section",
            text: { type: "mrkdwn", text: `Opções para a requisição *${pedido.reqId}*.\nSolicitante: <@${pedido.userId}>` },
          },
          {
            type: "actions",
            block_id: "acoes_pedido",
            elements: [
              {
                type: "button",
                action_id: "btn_aprovar",
                text: { type: "plain_text", text: "Entregue" },
                style: "primary",
                value: pedidoCompact
              },
              {
                type: "button",
                action_id: "btn_reservar",
                text: { type: "plain_text", text: "Reservar" },
                value: pedidoCompact
              }
            ]
          }
        ],
      });
    }

  } catch (e) {
    logger.error(e);
    const channelId = view.private_metadata || body.user.id;
    await client.chat.postEphemeral({
      channel: channelId, user: body.user.id,
      text: `Erro ao processar o pedido: ${e?.message || e}`
    });
  }
});


// ===== helpers de atualização de thread =====

function addOrUpdateStatusBelowActions(blocks, statusText) {
  const out = [];
  for (let i = 0; i < (blocks || []).length; i++) {
    const b = blocks[i];
    if (b && b.block_id === "acoes_pedido_status") continue;
    out.push(b);
    if (b && b.type === "actions" && b.block_id === "acoes_pedido") {
      const next = blocks[i + 1];
      if (next && next.block_id === "acoes_pedido_status") {
        i++;
      }
      out.push({
        type: "context",
        elements: [{ type: "mrkdwn", text: `*Status:* ${statusText}` }],
      });
    }
  }
  return out;
}

function closeAllActions(blocks, statusText) {
  return (blocks || []).map(b =>
    b.block_id === "acoes_pedido"
      ? {
          type: "section",
          block_id: "acoes_pedido_closed",
          text: { type: "mrkdwn", text: `*Status:* ${statusText}\n(Ações encerradas para esta requisição)` },
        }
      : b
  );
}

function removeOneButtonKeepOthers(blocks, actionIdToRemove, statusText) {
  const out = [];
  for (let i = 0; i < (blocks || []).length; i++) {
    const b = blocks[i];
    if (b && b.block_id === "acoes_pedido_status") continue;

    if (b.block_id === "acoes_pedido" && b.type === "actions" && Array.isArray(b.elements)) {
      const remaining = b.elements.filter(el => el.action_id !== actionIdToRemove);
      out.push({ ...b, elements: remaining });
      out.push({
        type: "context",
        elements: [{ type: "mrkdwn", text: `*Status:* ${statusText}` }],
      });

      const next = blocks[i + 1];
      if (next && next.block_id === "acoes_pedido_status") i++;
    } else {
      out.push(b);
    }
  }
  return out;
}

// ========================================
// Ações dos botões (op = aprovar ou reservar)
// ========================================
app.action("btn_aprovar", async ({ ack, body, client, logger }) => {
  await ack();

  const channelId = body.container?.channel_id || body.channel?.id;
  const ts        = body.container?.message_ts || body.message?.ts;

  const originalBlocks = body.message?.blocks || [];

  if (channelId && ts) {
    const processingBlocks = addOrUpdateStatusBelowActions(originalBlocks, "Processando aprovação…");
    await client.chat.update({ channel: channelId, ts, text: "Processando aprovação…", blocks: processingBlocks });
  }

  try {
    const pedido = JSON.parse(body.actions?.[0]?.value || "{}");
    const data   = await postToAppsScript("aprovar", pedido);

    if (!data?.ok) {
      const msgErro = data?.mensagemErro || "erro";
      const dica = msgErro.toLowerCase().includes("reserva")
        ? "Tente *Reservar* antes e depois clique em *Entregue*."
        : "Revise e tente novamente (ou *Reservar* antes).";

      if (channelId && ts) {
        const restored = addOrUpdateStatusBelowActions(originalBlocks, `❌ Falha ao aprovar ${pedido.reqId}: ${msgErro} — ${dica}`);
        await client.chat.update({
          channel: channelId,
          ts,
          text: `Falha ao aprovar: ${msgErro}`,
          blocks: restored
        });
      }
      return;
    }

    if (channelId && ts) {
      const finalText = `✅ *Aprovado:* Requisição *${data.reqId || pedido.reqId}* por <@${body.user.id}>. Chamando <@${pedido.userId}>.`;
      const closed = closeAllActions(originalBlocks, finalText);
      await client.chat.update({ channel: channelId, ts, text: finalText, blocks: closed });
    }
  } catch (e) {
    logger.error(e);
    if (channelId && ts) {
      const restored = addOrUpdateStatusBelowActions(originalBlocks, `❌ Erro ao aprovar: ${e?.message || e}`);
      await client.chat.update({
        channel: channelId,
        ts,
        text: "Erro ao aprovar",
        blocks: restored
      });
    }
  }
});

app.action("btn_reservar", async ({ ack, body, client, logger }) => {
  await ack();

  const channelId = body.container?.channel_id || body.channel?.id;
  const ts        = body.container?.message_ts || body.message?.ts;
  const originalBlocks = body.message?.blocks || [];

  if (channelId && ts) {
    const processingBlocks = addOrUpdateStatusBelowActions(originalBlocks, "Processando reserva…");
    await client.chat.update({ channel: channelId, ts, text: "Processando reserva…", blocks: processingBlocks });
  }

  try {
    const pedido = JSON.parse(body.actions?.[0]?.value || "{}");

    const payloadReservar = {
      ...pedido,
      userName: pedido.userId,          // 👈 grava o ID Slack no GAS (coluna G)
      slackChannel: channelId || "",    // 👈 vai pra coluna L
      slackTs: ts || ""                 // 👈 vai pra coluna M
    };

    const data   = await postToAppsScript("reservar", payloadReservar);

    if (!data?.ok) {
      if (channelId && ts) {
        const restored = addOrUpdateStatusBelowActions(originalBlocks, `❌ Falha ao reservar ${pedido.reqId}: ${data?.mensagemErro || "erro"}`);
        await client.chat.update({
          channel: channelId,
          ts,
          text: `Falha ao reservar ${pedido.reqId}`,
          blocks: restored
        });
      }
      return;
    }

    if (channelId && ts) {
      const finalText = `🗄️ *Reservado:* Itens da requisição *${pedido.reqId}* por <@${body.user.id}>. Chamando <@${pedido.userId}>.`;
      const finalBlocks = removeOneButtonKeepOthers(originalBlocks, "btn_reservar", finalText);
      await client.chat.update({ channel: channelId, ts, text: finalText, blocks: finalBlocks });
    }
  } catch (e) {
    logger.error(e);
    if (channelId && ts) {
      const restored = addOrUpdateStatusBelowActions(originalBlocks, `❌ Erro ao reservar: ${e?.message || e}`);
      await client.chat.update({
        channel: channelId,
        ts,
        text: `Erro ao reservar`,
        blocks: restored
      });
    }
  }
});

// =========================
/* /entrada → abre modal */
// =========================
app.command("/entrada", async ({ ack, body, client, logger }) => {
  await ack();
  try {
    await client.views.open({
      trigger_id: body.trigger_id,
      view: {
        type: "modal",
        callback_id: "entrada_submit",
        private_metadata: body.channel_id,
        title: { type: "plain_text", text: "Entrada de Peça" },
        submit: { type: "plain_text", text: "Registrar" },
        close: { type: "plain_text", text: "Cancelar" },
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text:
                "*Se a peça já existir*, preencha só **Código** e **Qtd**.\n" +
                "*Se não existir*, preencha também os campos do catálogo.",
            },
          },
          {
            type: "input",
            block_id: "cod",
            label: { type: "plain_text", text: "Código da Peça" },
            element: { type: "plain_text_input", action_id: "value" },
          },
          {
            type: "input",
            block_id: "qtd",
            label: { type: "plain_text", text: "Quantidade (Entrada)" },
            element: {
              type: "plain_text_input",
              action_id: "value",
              placeholder: { type: "plain_text", text: "Ex.: 5" },
            },
          },
          {
            type: "input",
            optional: true,
            block_id: "desc",
            label: { type: "plain_text", text: "Descrição (se for nova)" },
            element: { type: "plain_text_input", action_id: "value" },
          },
          {
            type: "input",
            optional: true,
            block_id: "unid",
            label: { type: "plain_text", text: "Unidade (UN, PC, M, KG...)" },
            element: { type: "plain_text_input", action_id: "value" },
          },
          {
            type: "input",
            optional: true,
            block_id: "cat",
            label: { type: "plain_text", text: "Categoria" },
            element: { type: "plain_text_input", action_id: "value" },
          },
          {
            type: "input",
            optional: true,
            block_id: "loc",
            label: { type: "plain_text", text: "Localização" },
            element: { type: "plain_text_input", action_id: "value" },
          },
          {
            type: "input",
            optional: true,
            block_id: "min",
            label: { type: "plain_text", text: "Mínimo (nível de reposição)" },
            element: { type: "plain_text_input", action_id: "value", placeholder: { type: "plain_text", text: "Ex.: 2" } },
          },
          {
            type: "input",
            optional: true,
            block_id: "obs",
            label: { type: "plain_text", text: "Observações" },
            element: { type: "plain_text_input", action_id: "value", multiline: true },
          },
          {
            type: "input",
            block_id: "custo",
            label: { type: "plain_text", text: "Preço de Custo" },
            element: {
              type: "plain_text_input",
              action_id: "value",
              placeholder: { type: "plain_text", text: "Ex.: 123,45" }
            }
          },
          {
            type: "input",
            block_id: "forn",
            label: { type: "plain_text", text: "Fornecedor" },
            element: { type: "plain_text_input", action_id: "value" }
          },
          {
            type: "input",
            block_id: "nf",
            label: { type: "plain_text", text: "NF (Número da Nota Fiscal)" },
            element: { type: "plain_text_input", action_id: "value" }
          },
        ],
      },
    });
  } catch (e) {
    logger.error(e);
  }
});

// ========================================
/* Submit do modal /entrada */
// ========================================
app.view("entrada_submit", async ({ ack, body, view, client, logger }) => {
  await ack();

  const userId = body.user.id;
  const userName = await getSlackDisplayName(client, userId);
  const channelId = await resolveTargetChannel(client, userId, view.private_metadata);

  const get = (bId) => view.state.values[bId]?.value?.value?.trim() || "";

  // 🔧 aplica MAIÚSCULO ao código de entrada também
  const codigo = normalizeCodigo(get("cod"));
  const qtdStr = get("qtd");
  const custoStr   = get("custo");
  const fornecedor = get("forn");
  const nf         = get("nf");
  const descricao = get("desc");
  const unidade = get("unid");
  const categoria = get("cat");
  const localizacao = get("loc");
  const minimoStr = get("min");
  const obs = get("obs");

  const qtd = Number((qtdStr || "").replace(",", "."));
  const custo = Number((custoStr || "").replace(",", "."));
  const minimo = minimoStr ? Number((minimoStr || "").replace(",", ".")) : null;

  if (!codigo || !qtd || isNaN(qtd) || qtd <= 0 || isNaN(custo) || custo <= 0 || !fornecedor || !nf) {
    await client.chat.postEphemeral({
      channel: channelId,
      user: userId,
      text: "Informe *Código*, *Quantidade*, *Preço de Custo*, *Fornecedor* e *NF* válidos."
    });
    return;
  }

  const bodyToSend = {
    userId,
    userName,
    item: {
      cod: codigo,
      qtd,
      custo,            // (o GAS pode ignorar se não usar ainda)
      fornecedor,       // (idem)
      nf,               // (idem)
      descricao,
      unidade,
      categoria,
      localizacao,
      minimo,
      obs,
    },
  };

  try {
    const data = await postToAppsScript("entrada", bodyToSend);

    if (!data.ok) {
      await client.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text: `Falha ao registrar entrada: ${data.mensagemErro || "erro desconhecido"}`,
      });
      return;
    }

    const texto =
      `*Entrada registrada*\n` +
      `• Código: \`${codigo}\`\n` +
      `• Qtd: *${qtd}*\n` +
      `• Preço de custo: *${custo}*\n` +
      `• Fornecedor: ${fornecedor}\n` +
      `• NF: ${nf}\n` +
      (data.catalogoCriado ? `• Catálogo: criado ✅\n` : "") +
      (obs ? `• Obs: ${obs}\n` : "") +
      (data.urlPlanilha ? `\n*Planilha:* ${data.urlPlanilha}` : "");

    await client.chat.postMessage({
      channel: channelId,
      text: "Entrada registrada",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Entrada de peça" } },
        { type: "section", text: { type: "mrkdwn", text: texto } },
        ...(data.urlPlanilha
          ? [{
              type: "actions",
              elements: [{ type: "button", text: { type: "plain_text", text: "Abrir Movimentações" }, url: data.urlPlanilha }]
            }]
          : []),
      ],
    });
  } catch (e) {
    logger.error(e);
    await client.chat.postEphemeral({
      channel: channelId, user: userId, text: `Erro ao contatar o Apps Script: ${e.message || e}`
    });
  }
});

// =========================
/* /criacao → abre modal (SEM campo de código) */
// =========================
app.command("/criacao", async ({ ack, body, client, logger }) => {
  await ack();
  try {
    await client.views.open({
      trigger_id: body.trigger_id,
      view: {
        type: "modal",
        callback_id: "criacao_submit",
        private_metadata: body.channel_id,
        title: { type: "plain_text", text: "Solicitar peça" },
        submit: { type: "plain_text", text: "Enviar" },
        close:  { type: "plain_text", text: "Cancelar" },
        blocks: [
          {
            type: "input",
            block_id: "descricao_b",
            label: { type: "plain_text", text: "Descrição da Peça *" },
            element: { type: "plain_text_input", action_id: "value" }
          },
          {
            type: "input",
            block_id: "unidade_b",
            label: { type: "plain_text", text: "Unidade *" },
            element: {
              type: "static_select",
              action_id: "value",
              placeholder: { type: "plain_text", text: "Selecione" },
              options: ["UN","PC","CJ","MT","KG","LT"].map(u => ({
                text: { type: "plain_text", text: u }, value: u
              }))
            }
          },
          {
            type: "input",
            block_id: "minimo_b",
            optional: true,
            label: { type: "plain_text", text: "Estoque mínimo (opcional)" },
            element: { type: "plain_text_input", action_id: "value", initial_value: "0" }
          },
          {
            type: "input",
            block_id: "local_b",
            optional: true,
            label: { type: "plain_text", text: "Localização (opcional)" },
            element: {
              type: "plain_text_input",
              action_id: "value",
              placeholder: { type: "plain_text", text: "Ex.: Estante A, Gaveta 3" }
            }
          },
          {
            type: "input",
            block_id: "obs_b",
            optional: true,
            label: { type: "plain_text", text: "Observações (opcional)" },
            element: {
              type: "plain_text_input",
              action_id: "value",
              multiline: true,
              placeholder: { type: "plain_text", text: "medidas, máquina, aplicação..." }
            }
          }
        ],
      },
    });
  } catch (e) {
    logger.error(e);
  }
});

// ========================================
/* Submit do modal /criacao */
// ========================================
app.view("criacao_submit", async ({ ack, body, view, client, logger }) => {
  await ack();
  try {
    const userId = body.user.id;
    const userName = await getSlackDisplayName(client, userId);
    const channelId = view.private_metadata || body.user.id;

    const get = (b) =>
      view.state.values[b]?.value?.value?.trim?.() ||
      view.state.values[b]?.value?.selected_option?.value ||
      "";

    const descricao = get("descricao_b");
    const unidade = get("unidade_b");
    const minimo = get("minimo_b") || "0";
    const local = get("local_b");
    const obs = get("obs_b");

    if (!descricao || !unidade) {
      await client.chat.postEphemeral({
        channel: channelId, user: userId,
        text: "Preencha *Descrição* e *Unidade*."
      });
      return;
    }

    const data = await postToAppsScript("solicitaCriacao", {
      solicitanteId: userId,
      descricao,
      unidade,
      minimo,
      local,
      obs
    });

    if (!data?.ok) {
      await client.chat.postEphemeral({
        channel: channelId, user: userId,
        text: `Falha ao solicitar criação: ${data?.mensagemErro || "erro desconhecido"}`
      });
      return;
    }

    const reqId = data.reqId;
    const sheetUrl = data.urlLinha;

    await client.chat.postMessage({
      channel: channelId,
      text: `Solicitação de criação ${reqId}`,
      blocks: [
        { type: "header", text: { type: "plain_text", text: `Solicitação de criação • ${reqId}` } },
        {
          type: "section",
          fields: [
            { type: "mrkdwn", text: `*Solicitante:* <@${userId}> (${userName})` },
            { type: "mrkdwn", text: `*Descrição:* ${descricao}` },
            { type: "mrkdwn", text: `*Unidade:* ${unidade}` },
            { type: "mrkdwn", text: `*Mínimo:* ${minimo}` },
            { type: "mrkdwn", text: `*Localização:* ${local || "—"}` },
            { type: "mrkdwn", text: `*Observações:* ${obs || "—"}` },
            { type: "mrkdwn", text: `*Pendência:* <${sheetUrl}|Ver na planilha>` }
          ]
        },
        {
          type: "context",
          elements: [
            { type: "mrkdwn", text: `🔔 <@${userId}> solicitou criação. Chamando <@${STOCK_CREATOR_USER_ID}> para *cadastrar a peça no catálogo* seguindo o padrão.` }
          ]
        }
      ]
    });

  } catch (e) {
    logger.error(e);
  }
});

// ====== Start ======
(async () => {
  await app.start();
  console.log("⚡ Bot rodando (Socket Mode)");
    const port = process.env.PORT || 3000;
    const server = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    } else {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("estoque-bot online");
    }
  });
  server.listen(port, () => console.log("HTTP keep-alive on :" + port));
})();

/*
ℹ️ SOBRE O PERMALINK
- O permalink da movimentação NÃO é feito no Node.
- Ele é gerado no Apps Script pela função addMov(...), que:
  1) insere a linha em "Movimentações";
  2) cria a URL direta da linha com urlLinha_(sheet, row);
  3) grava essa URL na coluna K (Permalink).
- Quando o cancelamento automático rodar (hourlyCheckReservations no GAS),
  ele posta no Slack e inclui esse permalink (coluna K) na mensagem.
*/
