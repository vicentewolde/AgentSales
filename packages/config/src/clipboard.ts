import { spawn } from "node:child_process";

// El portapapeles, para lo que nunca se imprime: la clave de un usuario de prueba de Mercado Libre
// (F4-T25) y los enlaces de invitación (F7, ADR-0021). `pbcopy` en macOS; en Linux (el Dell,
// ADR-0046) `wl-copy`, `xclip` o `xsel`, el primero que exista (revisión del 29-dic).

type Command = { name: string; args: string[] };

/** Los programas que sirven de portapapeles en una plataforma, en orden de preferencia. */
export function clipboardCommands(platform: NodeJS.Platform = process.platform): Command[] {
  if (platform === "darwin") return [{ name: "pbcopy", args: [] }];
  if (platform === "linux") {
    return [
      { name: "wl-copy", args: [] },
      { name: "xclip", args: ["-selection", "clipboard"] },
      { name: "xsel", args: ["--clipboard", "--input"] },
    ];
  }
  return [];
}

function copyWith(command: Command, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.name, command.args, { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", reject);
    // Puede terminar antes de leer: el `EPIPE` llega aquí, no como excepción suelta.
    child.stdin.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command.name} terminó con ${code}`)),
    );
    // Siempre por la entrada estándar, nunca como argumento: así no queda en `ps`.
    child.stdin.end(text);
  });
}

/** Copia con el primer portapapeles que funcione. */
export async function copyToClipboard(text: string): Promise<void> {
  let last: unknown = new Error("no hay portapapeles en esta plataforma");
  for (const command of clipboardCommands()) {
    try {
      return await copyWith(command, text);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

/** Si se puede usar el portapapeles: copiar un texto vacío lo prueba (vacía el portapapeles). */
export function clipboardReady(): Promise<boolean> {
  return copyToClipboard("").then(
    () => true,
    () => false,
  );
}
