import { beforeEach, describe, expect, it } from "vitest";
import {
  BEAM_MODEL,
  DEFAULT_FREE_MODEL,
  SUBQ_MODEL,
  SUBQ_MODEL_ID,
  autoModelFor,
  fallbackModel,
  isGoModel,
  isLimitError,
  isModelUnavailableError,
  markModelCoolingDown,
  modelsAvailable,
  pickAutoModel,
  pickVisionModel,
  type ChatModel,
} from "./models";

function installMemoryStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => Array.from(store.keys())[index] ?? null,
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

beforeEach(() => installMemoryStorage());

describe("catálogo de modelos do OpenCode", () => {
  it("usa o id atual do SubQ Savant 1.4 no OpenCode Go", () => {
    expect(SUBQ_MODEL_ID).toBe("opencode-go/subq-savant-1.4");
    expect(SUBQ_MODEL.id).toBe(SUBQ_MODEL_ID);
    expect(SUBQ_MODEL.vision).toBe(true);
  });

  it("DeepSeek V4.1 Flash grátis também enxerga imagens", () => {
    expect(DEFAULT_FREE_MODEL.vision).toBe(true);
    expect(DEFAULT_FREE_MODEL.limited).toBe(true);
    expect(isGoModel(DEFAULT_FREE_MODEL)).toBe(false);
    expect(isGoModel(BEAM_MODEL)).toBe(true);
  });
});

describe("erros de modelo indisponível x limite", () => {
  it("reconhece Model unavailable e provider.no-route", () => {
    expect(isModelUnavailableError("Model unavailable: opencode-go/beam-contributor")).toBe(true);
    expect(isModelUnavailableError("provider.no-route")).toBe(true);
    expect(isModelUnavailableError("Model not found: foo/bar")).toBe(true);
    expect(isModelUnavailableError("Free usage limit reached. Connect a provider...")).toBe(false);
    expect(isModelUnavailableError("OpenCode Go monthly usage limit reached.")).toBe(false);
  });

  it("reconhece o limite diário grátis e o limite mensal do Go", () => {
    expect(
      isLimitError(
        "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.",
      ),
    ).toBe(true);
    expect(isLimitError("OpenCode Go monthly usage limit reached. Switch to a free model...")).toBe(true);
    expect(isLimitError("Model unavailable: opencode-go/beam-contributor")).toBe(false);
  });
});

describe("pool sem OpenCode Go (usuário sem assinatura no modo direto)", () => {
  const noGo = (now = 1000) => modelsAvailable(now).filter((m) => !isGoModel(m));

  it("automático cai no DeepSeek V4.1 Flash grátis", () => {
    expect(pickAutoModel("quick", noGo())).toBe(DEFAULT_FREE_MODEL);
    expect(pickAutoModel("deep", noGo())).toBe(DEFAULT_FREE_MODEL);
    expect(autoModelFor("refatore isso", false, noGo()).model).toBe(DEFAULT_FREE_MODEL);
  });

  it("Guia/Tela cai no DeepSeek V4.1 Flash grátis (enxerga imagens)", () => {
    expect(pickVisionModel(null, 1000, noGo(1000))).toBe(DEFAULT_FREE_MODEL);
  });

  it("não faz fallback para modelo OpenCode Go quando o pool não tem Go", () => {
    markModelCoolingDown(DEFAULT_FREE_MODEL.id, 1000);
    expect(noGo(1000)).toEqual([]);
    expect(fallbackModel(DEFAULT_FREE_MODEL.id, 1000, noGo(1000))).toBeNull();
  });

  it("com Go disponível continua preferindo Beam e SubQ", () => {
    expect(pickAutoModel("quick", modelsAvailable(1000))).toBe(BEAM_MODEL);
    expect(pickVisionModel(null, 1000)).toBe(SUBQ_MODEL);
  });

  it("fallback e visão usam o pool recebido", () => {
    const fake: ChatModel = { ...DEFAULT_FREE_MODEL, id: "outro/modelo", name: "Outro" };
    expect(fallbackModel(DEFAULT_FREE_MODEL.id, 1000, [fake])).toBe(fake);
    expect(pickVisionModel(null, 1000, [fake])).toBe(fake);
  });
});
