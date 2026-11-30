// Exécuté une fois au démarrage du serveur : lance l'envoi des rappels de la veille.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startReminderScheduler } = await import("./lib/reminders");
  startReminderScheduler();
}
