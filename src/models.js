/**
 * PokéVault Object-Oriented Domain Model
 * Encapsulates Binders, Cards, Graded Slabs, Grading Submissions,
 * Centering Profiles, and Vault Repository persistence/sync.
 */

export class CenteringProfile {
  constructor({ side = "front", outer = null, inner = null } = {}) {
    this.side = side;
    this.outer = outer || { l: 0.14, r: 0.86, t: 0.10, b: 0.90 };
    this.inner = inner || { l: 0.21, r: 0.79, t: 0.16, b: 0.84 };
  }

  computeMetrics() {
    const leftW = Math.max(0.001, this.inner.l - this.outer.l);
    const rightW = Math.max(0.001, this.outer.r - this.inner.r);
    const topH = Math.max(0.001, this.inner.t - this.outer.t);
    const botH = Math.max(0.001, this.outer.b - this.inner.b);

    const hSum = leftW + rightW;
    const vSum = topH + botH;
    const lPct = (leftW / hSum) * 100;
    const rPct = 100 - lPct;
    const tPct = (topH / vSum) * 100;
    const bPct = 100 - tPct;

    const hOffset = lPct - 50;
    const vOffset = tPct - 50;
    const worstMax = Math.max(lPct, rPct, tPct, bPct);
    const worstMin = 100 - worstMax;
    const worstOff = worstMax - 50;

    return { leftW, rightW, topH, botH, lPct, rPct, tPct, bPct, hOffset, vOffset, worstMax, worstMin, worstOff };
  }

  isEligibleFor(grader = "PSA 10") {
    const { worstMax } = this.computeMetrics();
    const isBack = this.side === "back";
    if (grader === "BGS 10 Black") return worstMax <= 50.5;
    if (grader === "PSA 9") return worstMax <= (isBack ? 90 : 60);
    return worstMax <= (isBack ? 75 : 55);
  }

  toSummaryNote() {
    const m = this.computeMetrics();
    const fmt = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
    return `Centering (${this.side}): H ${m.lPct.toFixed(1)}/${m.rPct.toFixed(1)} (${fmt(m.hOffset)}), V ${m.tPct.toFixed(1)}/${m.bPct.toFixed(1)} (${fmt(m.vOffset)})`;
  }
}

export class PokemonCard {
  constructor(data = {}) {
    this.id = data.id || `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.binderId = data.binderId || "b-main";
    this.name = data.name || "";
    this.set = data.set || "";
    this.number = data.number || "—";
    this.era = data.era || "Custom";
    this.type = data.type || "Fire";
    this.rarity = data.rarity || "Rare";
    this.hp = Number(data.hp) || 0;
    this.finish = data.finish || "Special Foil";
    this.condition = data.condition || "Raw NM";
    this.qty = Math.max(1, Number(data.qty) || 1);
    this.purchasePrice = Math.max(0, Number(data.purchasePrice) || 0);
    this.marketPrice = Math.max(0, Number(data.marketPrice) || 0);
    this.rawPrice = Number(data.rawPrice) || this.marketPrice;
    this.psa9Price = Number(data.psa9Price) || Math.round(this.rawPrice * 1.2);
    this.psa10Price = Number(data.psa10Price) || Math.round(this.rawPrice * 2.3);
    this.change30d = Number(data.change30d) || 0;
    this.history12m = Array.isArray(data.history12m) ? data.history12m : [];
    this.isTradeable = Boolean(data.isTradeable);
    this.notes = data.notes || "";
    this.addedAt = data.addedAt || Date.now();
    this.certNumber = data.certNumber || "";
    this.certAuth = data.certAuth || null;
  }

  static isGradedCondition(cond) {
    return /^(PSA|CGC|BGS|SGC|TAG)\s/.test(cond || "");
  }

  isGraded() {
    return PokemonCard.isGradedCondition(this.condition);
  }

  totalValue() {
    return this.marketPrice * this.qty;
  }

  totalCost() {
    return this.purchasePrice * this.qty;
  }

  unrealizedGain() {
    return this.totalValue() - this.totalCost();
  }

  gradingUpside(fee = 21) {
    if (this.isGraded()) return 0;
    return Math.max(0, (this.psa10Price - this.marketPrice - fee) * this.qty);
  }

  toJSON() {
    return {
      id: this.id,
      binderId: this.binderId,
      name: this.name,
      set: this.set,
      number: this.number,
      era: this.era,
      type: this.type,
      rarity: this.rarity,
      hp: this.hp,
      finish: this.finish,
      condition: this.condition,
      certNumber: this.certNumber,
      certAuth: this.certAuth,
      qty: this.qty,
      purchasePrice: this.purchasePrice,
      marketPrice: this.marketPrice,
      rawPrice: this.rawPrice,
      psa9Price: this.psa9Price,
      psa10Price: this.psa10Price,
      change30d: this.change30d,
      history12m: this.history12m,
      isTradeable: this.isTradeable,
      notes: this.notes,
      addedAt: this.addedAt
    };
  }
}

export class GradedSlab extends PokemonCard {
  constructor(data = {}) {
    super(data);
    const parts = String(this.condition || "").split(" ");
    this.grader = data.grader || parts[0] || "PSA";
    this.gradeScore = data.gradeScore || parts[1] || "10";
  }

  isAuthentic() {
    return this.certAuth?.status === "verified";
  }

  toJSON() {
    return {
      ...super.toJSON(),
      grader: this.grader,
      gradeScore: this.gradeScore
    };
  }
}

export function createCardModel(data) {
  return PokemonCard.isGradedCondition(data?.condition)
    ? new GradedSlab(data)
    : new PokemonCard(data);
}

export class Binder {
  constructor({ id, name, description = "", isPrivate = true } = {}) {
    this.id = id || `b-${Date.now()}`;
    this.name = name || "New Binder";
    this.description = description;
    this.isPrivate = Boolean(isPrivate);
  }

  getCards(allCards) {
    return allCards.filter((c) => c.binderId === this.id);
  }

  totalValue(allCards) {
    return this.getCards(allCards).reduce((sum, c) => sum + c.totalValue(), 0);
  }

  cardCount(allCards) {
    return this.getCards(allCards).reduce((sum, c) => sum + c.qty, 0);
  }

  toJSON() {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      isPrivate: this.isPrivate
    };
  }
}

export class GradingSubmission {
  static STAGES = [
    "Prepping",
    "Dropped Off",
    "Received by Grader",
    "Grading & QC",
    "Ready / Shipped",
    "Returned & Slabbed"
  ];

  constructor(data = {}) {
    this.id = data.id || `sub-${Date.now()}`;
    this.label = data.label || "Grading Submission";
    this.grader = data.grader || "PSA";
    this.channel = data.channel || "GameStop In-Store";
    this.orderNumber = data.orderNumber || "";
    this.droppedAt = data.droppedAt || new Date().toISOString().slice(0, 10);
    this.estDays = Number(data.estDays) || 55;
    this.feeTotal = Number(data.feeTotal) || 0;
    this.stage = Number(data.stage) || 0;
    this.items = Array.isArray(data.items) ? data.items : [];
  }

  isComplete() {
    return this.stage >= GradingSubmission.STAGES.length - 1;
  }

  advanceStage() {
    this.stage = Math.min(GradingSubmission.STAGES.length - 1, this.stage + 1);
    return this.stage;
  }

  toJSON() {
    return {
      id: this.id,
      label: this.label,
      grader: this.grader,
      channel: this.channel,
      orderNumber: this.orderNumber,
      droppedAt: this.droppedAt,
      estDays: this.estDays,
      feeTotal: this.feeTotal,
      stage: this.stage,
      items: this.items
    };
  }
}

export class UserAccount {
  constructor({ id = "", email = "", displayName = "", token = "" } = {}) {
    this.id = id;
    this.email = email;
    this.displayName = displayName;
    this.token = token;
  }

  isAuthenticated() {
    return Boolean(this.id && this.token);
  }

  initials() {
    const src = (this.displayName || this.email || "U").trim();
    return src.slice(0, 2).toUpperCase();
  }

  toJSON() {
    return {
      id: this.id,
      email: this.email,
      displayName: this.displayName,
      token: this.token
    };
  }
}

export class VaultRepository {
  constructor(storageKey = "pokefolio_vault_v1") {
    this.storageKey = storageKey;
  }

  loadLocal(fallbackFactory) {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return this.hydrate(fallbackFactory());
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.cards) || !Array.isArray(parsed.binders)) {
        return this.hydrate(fallbackFactory());
      }
      return this.hydrate({ ...fallbackFactory(), ...parsed });
    } catch {
      return this.hydrate(fallbackFactory());
    }
  }

  hydrate(raw) {
    return {
      ...raw,
      account: new UserAccount(raw.account || {}),
      binders: (raw.binders || []).map((b) => new Binder(b)),
      cards: (raw.cards || []).map((c) => createCardModel(c)),
      submissions: (raw.submissions || []).map((s) => new GradingSubmission(s))
    };
  }

  saveLocal(state) {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }

  async register(email, password, displayName) {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "register", email, password, displayName })
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Registration failed");
    return new UserAccount({ ...json.user, token: json.token });
  }

  async login(email, password) {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "login", email, password })
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Sign in failed");
    return new UserAccount({ ...json.user, token: json.token });
  }

  async checkCloudStatus(token = "") {
    try {
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch("/api/vault", { method: "GET", headers });
      if (!res.ok) return { configured: false };
      return await res.json();
    } catch {
      return { configured: false };
    }
  }

  async pushToCloud(vaultId, state, token = "") {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    // Strip auth token from stored vault payload for clean separation
    const payload = { ...state, account: undefined };
    const res = await fetch("/api/vault", {
      method: "PUT",
      headers,
      body: JSON.stringify({ vaultId, data: payload })
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Cloud sync failed");
    return json;
  }

  async pullFromCloud(vaultId, token = "") {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const url = token ? "/api/vault" : `/api/vault?vaultId=${encodeURIComponent(vaultId)}`;
    const res = await fetch(url, { method: "GET", headers });
    const json = await res.json();
    if (!res.ok) {
      const err = new Error(json.error || "Cloud fetch failed");
      err.status = res.status;
      throw err;
    }
    return json;
  }
}
