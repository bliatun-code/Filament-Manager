import { invoke } from "./tauri_invoke";
import type { CreatePrinterInput, SaveBambuLiveIntegrationInput } from "./tauri_printer_client";

export async function updatePrinterSettings(
  printer: CreatePrinterInput,
  live: SaveBambuLiveIntegrationInput | null,
  review: { library_id: string; target_generation: number },
) {
  return invoke<void>("update_printer_settings", { printer, live, review });
}
