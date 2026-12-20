function normalizeCommandName(name) {
  // English I must become i, while Turkish İ must not leave a combining dot.
  // Keep ı distinct: existing Turkish/ascii aliases already cover both forms.
  return String(name ?? "").trim().normalize("NFC").replace(/İ/g, "i").toLowerCase();
}

class CommandRegistry {
  constructor(commands = []) {
    this.commands = [];
    this.lookup = new Map();
    commands.forEach((command) => this.register(command));
  }

  register(command) {
    if (!command?.name || typeof command.execute !== "function") {
      throw new TypeError("Komut için name ve execute gereklidir.");
    }

    const names = [command.name, ...(command.aliases || [])];
    for (const name of names) {
      const normalizedName = normalizeCommandName(name);
      if (!normalizedName || this.lookup.has(normalizedName)) {
        throw new Error(`Geçersiz veya tekrarlanan komut adı: ${name}`);
      }
      this.lookup.set(normalizedName, command);
    }

    this.commands.push(Object.freeze({ ...command }));
    return this;
  }

  find(name) {
    return this.lookup.get(normalizeCommandName(name)) ?? null;
  }

  list() {
    return [...this.commands];
  }
}

module.exports = {
  CommandRegistry,
  normalizeCommandName,
};
