import { releaseExpiredReservations } from '../services/stockService.js';

export function startReservationExpiryCron(intervalMs = 60_000): { stop: () => void } {
  let running = false;

  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void releaseExpiredReservations()
      .then((count) => {
        if (count > 0) {
          console.log(`[cron] ${count} reserva(s) expirada(s) cancelada(s) e estoque devolvido.`);
        }
      })
      .catch((err) => {
        console.error('[cron] erro ao liberar reservas expiradas:', err);
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);

  return {
    stop: () => clearInterval(timer),
  };
}
