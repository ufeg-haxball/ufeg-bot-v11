const { HELP_CATEGORIES } = require("../../config/help-menu.config");
const { t, normalizeLanguage } = require("../i18n");
const { getPlayerDisplayName } = require('../room/players/player-display-name');
const { COLOR, announce } = require("./helpers");
const { textWidth, padding } = require('./rank-card-layout');

const PANEL_BORDER = "─".repeat(48);

function createMessagePanel(message) {
  return `${PANEL_BORDER}\n${message}\n${PANEL_BORDER}`;
}

function translate(session, key, params = {}) {
  return t(normalizeLanguage(session?.language), key, params);
}

function getAvailableCategories() {
  return HELP_CATEGORIES;
}

function formatMenuEntry(category, session) {
  const language = normalizeLanguage(session?.language);
  const indent = (language === 'tr' && [4, 6].includes(category.id))
    || (language === 'en' && [5, 6].includes(category.id));
  return `${indent ? ' ' : ''}[${category.id}] ${translate(session, category.titleKey)}`;
}

function formatCategoryMenu(categories, session) {
  const entries = categories.map(category => formatMenuEntry(category, session));
  const rows = Math.min(3, entries.length);
  const columns = Array.from({ length: Math.ceil(entries.length / rows) }, (_, index) =>
    entries.slice(index * rows, (index + 1) * rows));
  const widths = columns.map(column => Math.max(180,
    ...column.map(entry => textWidth(entry, { bold: false }) + 24)));
  return Array.from({ length: rows }, (_, row) => columns.map((column, index) => {
    const entry = column[row] || '';
    return index === columns.length - 1 ? entry
      : entry + padding(widths[index] - textWidth(entry, { bold: false }));
  }).join('').trimEnd()).join('\n');
}

function openHelpMenu({ room, player, session }) {
  session.helpMenuActive = true;
  session.helpMenuCategoryId = null;
  const message = [
    '📖 ' + translate(session, "help.intro", { name: getPlayerDisplayName(player, session) }).replace(/^▸\s*/u, ''),
    formatCategoryMenu(getAvailableCategories(), session),
  ].join("\n");
  const width = Math.max(...message.split('\n').map(line => textWidth(line, { bold: false })));
  const border = '─'.repeat(Math.ceil(width / textWidth('─', { bold: false })));
  announce(room, `${border}\n${message}\n${border}`, player.id, {
    color: COLOR.INFO,
    style: "normal",
    sound: 1,
  });
}

function sendCommandCategory({ room, player, session, registry }, category) {
  const commandLines = category.commands
    .map((item) => {
      const command = item.name ? registry.find(item.name) : null;
      const english = normalizeLanguage(session?.language) === "en";
      const usage = (english ? item.usageEn : item.usage) || (command
        ? normalizeLanguage(session?.language) === "en"
          ? command.usageEn || command.usage
          : command.usage
        : "");
      const description = translate(session, item.textKey);
      const status = item.ready === false
        ? ` (${translate(session, "help.notReady")})`
        : "";
      return `  ${usage}  —  ${description}${status}`;
    }).join("\n");

  const message = `${translate(session, "help.category", {
    title: translate(session, category.titleKey),
    commands: commandLines,
  })}`;
  const chunks=[];let chunk='';
  for(const line of message.split('\n')) {
    if(chunk && chunk.length+line.length+1>900){chunks.push(chunk);chunk='';}
    chunk+=(chunk?'\n':'')+line;
  }
  if(chunk)chunks.push(chunk);
  for(const [index,text] of chunks.entries()) announce(room, text, player.id, {
    color: COLOR.INFO,
    style: "normal",
    sound: index===0?1:0,
  });
}

function closeHelpMenu(session) {
  if (!session) return;
  session.helpMenuActive = false;
  session.helpMenuCategoryId = null;
}

function handleHelpSelection(context) {
  const { room, player, session, message, registry } = context;
  if (!session?.helpMenuActive) return false;
  const category = getAvailableCategories().find(
    (item) => item.id === Number(String(message).trim()),
  );
  closeHelpMenu(session);
  if (!category) {
    announce(room, translate(session, "help.invalid"), player.id, {
      color: COLOR.INFO,
      style: "normal",
      sound: 1,
    });
    return true;
  }
  sendCommandCategory(context, category);
  return true;
}

module.exports = {
  PANEL_BORDER,
  closeHelpMenu,
  createMessagePanel,
  getAvailableCategories,
  handleHelpSelection,
  openHelpMenu,
};
