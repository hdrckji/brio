import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OrderError,
  STRIPE_HOLD_MINUTES,
  createOrder,
  getBookableSlots,
  isSerializationConflict,
  markOrderPaidManually,
  markStripeOrderPaid,
  releaseAbandonedOrders,
} from "@/lib/orders";
import { enabledPaymentMethods, getSettings, saveSettings } from "@/lib/settings";
import { db, hoursFromNow, insertOrder, makePoint, makeProduct, makeSlot, orderInput, resetDb } from "./helpers/db";

// Les emails ne partent pas : on note seulement ce qui aurait été envoyé.
const outbox = vi.hoisted(() => [] as { to: string; subject: string }[]);
vi.mock("@/lib/email", () => ({
  emailConfigured: () => true,
  sendEmail: async (to: string, subject: string) => void outbox.push({ to, subject }),
  deliverEmail: async (to: string, subject: string) => void outbox.push({ to, subject }),
}));

beforeEach(async () => {
  await resetDb();
  outbox.length = 0;
});

describe("createOrder", () => {
  it("calcule les prix depuis la base et regroupe les lignes identiques", async () => {
    const cougnou = await makeProduct({ name: "Cougnou", priceCents: 850, variants: [{ name: "Sucre" }, { name: "Chocolat", priceCents: 950 }] });
    const stollen = await makeProduct({ name: "Stollen", priceCents: 1200 });
    const slot = await makeSlot();
    const [sucre, chocolat] = cougnou.variants;

    const order = await createOrder(
      orderInput({
        pickupSlotId: slot.id,
        items: [
          { productId: cougnou.id, variantId: chocolat.id, quantity: 2 },
          { productId: cougnou.id, variantId: sucre.id, quantity: 1 },
          { productId: stollen.id, quantity: 1 },
          { productId: stollen.id, variantId: null, quantity: 2 },
        ],
      }),
    );

    const lines = order.items.map((i) => [i.productName, i.variantName, i.unitPriceCents, i.quantity]);
    expect(lines).toHaveLength(3);
    expect(lines).toContainEqual(["Cougnou", "Chocolat", 950, 2]);
    expect(lines).toContainEqual(["Cougnou", "Sucre", 850, 1]); // pas de prix propre : celui du produit
    expect(lines).toContainEqual(["Stollen", "", 1200, 3]);
    expect(order.totalCents).toBe(2 * 950 + 850 + 3 * 1200);
    expect(order.reference).toMatch(/^BR-[A-HJ-NP-Z2-9]{6}$/);
  });

  it("confirme tout de suite une commande en espèces ou par virement, et envoie la confirmation", async () => {
    const product = await makeProduct();
    const slot = await makeSlot();
    await saveSettings({ notifyEmail: "boulangerie@exemple.test" });

    const order = await createOrder(orderInput({ pickupSlotId: slot.id, paymentMethod: "TRANSFER", items: [{ productId: product.id, quantity: 1 }] }));

    expect(order.status).toBe("CONFIRMED");
    expect(order.paymentStatus).toBe("PENDING");
    expect(outbox.map((m) => m.to)).toEqual(["camille@exemple.test", "boulangerie@exemple.test"]);
  });

  it("met une commande par carte en attente de paiement, sans email", async () => {
    const product = await makeProduct();
    const slot = await makeSlot();

    const order = await createOrder(orderInput({ pickupSlotId: slot.id, paymentMethod: "STRIPE", items: [{ productId: product.id, quantity: 1 }] }));

    expect(order.status).toBe("AWAITING_PAYMENT");
    expect(outbox).toHaveLength(0);
  });

  describe("refuse", () => {
    const expectRefused = async (promise: Promise<unknown>, message: RegExp) => {
      await expect(promise).rejects.toThrow(OrderError);
      await expect(promise).rejects.toThrow(message);
      expect(await db.order.count()).toBe(0);
    };

    it("quand la boutique est fermée", async () => {
      const product = await makeProduct();
      const slot = await makeSlot();
      await saveSettings({ shopOpen: "false" });
      await expectRefused(createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: product.id, quantity: 1 }] })), /fermées/);
    });

    it("un panier vide ou sans quantité", async () => {
      const product = await makeProduct();
      const slot = await makeSlot();
      await expectRefused(createOrder(orderInput({ pickupSlotId: slot.id, items: [] })), /vide/);
      await expectRefused(createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: product.id, quantity: 0 }] })), /vide/);
    });

    it("un produit masqué ou inconnu", async () => {
      const hidden = await makeProduct({ active: false });
      const slot = await makeSlot();
      await expectRefused(createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: hidden.id, quantity: 1 }] })), /plus disponible/);
      await expectRefused(createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: "inconnu", quantity: 1 }] })), /plus disponible/);
    });

    it("un produit à goûts commandé sans goût, avec un goût masqué ou avec celui d'un autre produit", async () => {
      const cougnou = await makeProduct({ name: "Cougnou", variants: [{ name: "Sucre" }, { name: "Raisins", active: false }] });
      const other = await makeProduct({ name: "Sablés", variants: [{ name: "Vanille" }] });
      const slot = await makeSlot();
      const order = (variantId?: string) => createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: cougnou.id, variantId, quantity: 1 }] }));
      await expectRefused(order(), /plus disponible/);
      await expectRefused(order(cougnou.variants[1].id), /plus disponible/);
      await expectRefused(order(other.variants[0].id), /plus disponible/);
    });

    it("un goût sur un produit qui n'en a plus", async () => {
      const stollen = await makeProduct();
      const slot = await makeSlot();
      await expectRefused(createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: stollen.id, variantId: "ancien-gout", quantity: 1 }] })), /a changé/);
    });

    it("un créneau inconnu, fermé, ou dont le point de retrait est fermé", async () => {
      const product = await makeProduct();
      const items = [{ productId: product.id, quantity: 1 }];
      const closedSlot = await makeSlot({ active: false });
      const closedPoint = await makePoint({ active: false });
      const slotOfClosedPoint = await makeSlot({ pickupPointId: closedPoint.id });
      await expectRefused(createOrder(orderInput({ pickupSlotId: "inconnu", items })), /pas disponible/);
      await expectRefused(createOrder(orderInput({ pickupSlotId: closedSlot.id, items })), /pas disponible/);
      await expectRefused(createOrder(orderInput({ pickupSlotId: slotOfClosedPoint.id, items })), /pas disponible/);
    });

    it("un créneau trop proche (délai minimum)", async () => {
      const product = await makeProduct();
      const tooSoon = await makeSlot({ startsAt: hoursFromNow(23) });
      await expectRefused(createOrder(orderInput({ pickupSlotId: tooSoon.id, items: [{ productId: product.id, quantity: 1 }] })), /au moins 24 h/);
    });
  });

  it("applique le délai minimum réglé dans les paramètres", async () => {
    const product = await makeProduct();
    const slot = await makeSlot({ startsAt: hoursFromNow(23) });
    await saveSettings({ leadTimeHours: "12" });
    const order = await createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: product.id, quantity: 1 }] }));
    expect(order.status).toBe("CONFIRMED");
  });
});

describe("capacité des créneaux", () => {
  it("refuse la commande de trop, et ne compte pas les commandes annulées", async () => {
    const product = await makeProduct();
    const slot = await makeSlot({ capacity: 2 });
    const input = orderInput({ pickupSlotId: slot.id, items: [{ productId: product.id, quantity: 1 }] });

    const first = await createOrder(input);
    await createOrder(input);
    await expect(createOrder(input)).rejects.toThrow(/complet/);

    await db.order.update({ where: { id: first.id }, data: { status: "CANCELLED" } });
    await expect(createOrder(input)).resolves.toMatchObject({ status: "CONFIRMED" });
  });

  it("ne dépasse jamais la capacité quand beaucoup de clients commandent au même instant", async () => {
    const product = await makeProduct();
    const slot = await makeSlot({ capacity: 3 });
    const attempt = (i: number) =>
      createOrder(orderInput({ pickupSlotId: slot.id, email: `client${i}@exemple.test`, items: [{ productId: product.id, quantity: 1 }] }));

    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => attempt(i)));

    const refused = results.filter((r) => r.status === "rejected");
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await db.order.count({ where: { pickupSlotId: slot.id } })).toBe(3);
    // Les clients refusés reçoivent un message compréhensible, jamais une erreur technique.
    for (const r of refused) {
      expect(r.reason).toBeInstanceOf(OrderError);
      expect(r.reason.message).toMatch(/complet|très demandé/);
    }
  });

  it("reconnaît un conflit de transactions, quelle que soit la forme de l'erreur", () => {
    expect(isSerializationConflict({ code: "P2034" })).toBe(true);
    expect(isSerializationConflict({ name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" } })).toBe(true);
    expect(isSerializationConflict(new OrderError("Ce créneau est complet"))).toBe(false);
    expect(isSerializationConflict({ code: "P2002" })).toBe(false);
    expect(isSerializationConflict(null)).toBe(false);
  });

  it("libère la place d'un paiement par carte abandonné", async () => {
    const product = await makeProduct();
    const slot = await makeSlot({ capacity: 1 });
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    const abandoned = await insertOrder({ pickupSlotId: slot.id, status: "AWAITING_PAYMENT", paymentMethod: "STRIPE", createdAt: minutesAgo(STRIPE_HOLD_MINUTES + 1) });
    const input = orderInput({ pickupSlotId: slot.id, items: [{ productId: product.id, quantity: 1 }] });

    // createOrder fait lui-même le ménage : la place est de nouveau libre.
    await expect(createOrder(input)).resolves.toMatchObject({ status: "CONFIRMED" });
    expect((await db.order.findUniqueOrThrow({ where: { id: abandoned.id } })).status).toBe("CANCELLED");
  });

  it("garde la place d'un paiement par carte encore en cours", async () => {
    const product = await makeProduct();
    const slot = await makeSlot({ capacity: 1 });
    const pending = await insertOrder({ pickupSlotId: slot.id, status: "AWAITING_PAYMENT", paymentMethod: "STRIPE", createdAt: new Date(Date.now() - 10 * 60_000) });

    await releaseAbandonedOrders();

    expect((await db.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("AWAITING_PAYMENT");
    await expect(createOrder(orderInput({ pickupSlotId: slot.id, items: [{ productId: product.id, quantity: 1 }] }))).rejects.toThrow(/complet/);
  });
});

describe("getBookableSlots", () => {
  it("liste les créneaux réservables avec leurs places restantes", async () => {
    const point = await makePoint({ name: "Atelier" });
    const closedPoint = await makePoint({ name: "Fermé", active: false });
    const open = await makeSlot({ pickupPointId: point.id, capacity: 2 });
    await makeSlot({ pickupPointId: point.id, startsAt: hoursFromNow(5) }); // trop proche
    await makeSlot({ pickupPointId: point.id, active: false });
    await makeSlot({ pickupPointId: closedPoint.id });
    await insertOrder({ pickupSlotId: open.id });
    await insertOrder({ pickupSlotId: open.id, status: "CANCELLED" });

    const points = await getBookableSlots();

    expect(points.map((p) => p.name)).toEqual(["Atelier"]);
    expect(points[0].slots.map((s) => [s.id, s.remaining])).toEqual([[open.id, 1]]);
  });
});

describe("paiements", () => {
  it("confirme une commande payée par carte, une seule fois", async () => {
    const slot = await makeSlot();
    const order = await insertOrder({ pickupSlotId: slot.id, status: "AWAITING_PAYMENT", paymentMethod: "STRIPE", stripeSessionId: "cs_test_1" });

    // Le webhook et la page de retour peuvent arriver tous les deux.
    await markStripeOrderPaid(order.id, "cs_test_1");
    await markStripeOrderPaid(order.id, "cs_test_1");

    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    expect(outbox.filter((m) => m.subject.includes("confirmée"))).toHaveLength(1);
  });

  it("ignore une session Stripe qui n'est pas celle de la commande", async () => {
    const slot = await makeSlot();
    const order = await insertOrder({ pickupSlotId: slot.id, status: "AWAITING_PAYMENT", paymentMethod: "STRIPE", stripeSessionId: "cs_test_1" });

    await markStripeOrderPaid(order.id, "cs_test_autre");

    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "AWAITING_PAYMENT", paymentStatus: "PENDING" });
    expect(outbox).toHaveLength(0);
  });

  it("réactive une commande libérée entre-temps si le client a finalement payé", async () => {
    const slot = await makeSlot();
    const order = await insertOrder({ pickupSlotId: slot.id, status: "CANCELLED", paymentMethod: "STRIPE", stripeSessionId: "cs_test_1" });

    await markStripeOrderPaid(order.id, "cs_test_1");

    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
  });

  it("prévient le client à la réception d'un virement, pas pour des espèces", async () => {
    const slot = await makeSlot();
    const transfer = await insertOrder({ pickupSlotId: slot.id, paymentMethod: "TRANSFER" });
    const cash = await insertOrder({ pickupSlotId: slot.id, paymentMethod: "CASH" });

    await markOrderPaidManually(transfer.id);
    await markOrderPaidManually(transfer.id);
    await markOrderPaidManually(cash.id);

    expect(await db.order.count({ where: { paymentStatus: "PAID" } })).toBe(2);
    expect(outbox.map((m) => m.subject)).toEqual([expect.stringContaining("Paiement reçu")]);
  });
});

describe("modes de paiement proposés", () => {
  it("ne propose le virement qu'avec un IBAN, et la carte qu'avec une clé Stripe", async () => {
    expect(enabledPaymentMethods(await getSettings())).toEqual(["CASH"]);

    await saveSettings({ bankIban: "BE00 0000 0000 0000" });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    expect(enabledPaymentMethods(await getSettings())).toEqual(["STRIPE", "TRANSFER", "CASH"]);

    await saveSettings({ paymentCash: "false", paymentStripe: "false" });
    expect(enabledPaymentMethods(await getSettings())).toEqual(["TRANSFER"]);
    vi.unstubAllEnvs();
  });
});
