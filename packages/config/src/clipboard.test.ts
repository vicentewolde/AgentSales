import { describe, expect, it } from "vitest";
import { clipboardCommands } from "./clipboard.js";

describe("clipboardCommands", () => {
  it("macOS usa pbcopy", () => {
    expect(clipboardCommands("darwin")).toEqual([{ name: "pbcopy", args: [] }]);
  });

  it("Linux prueba wl-copy, xclip y xsel, y el texto nunca va como argumento", () => {
    const commands = clipboardCommands("linux");
    expect(commands.map((c) => c.name)).toEqual(["wl-copy", "xclip", "xsel"]);
    for (const command of commands) expect(command.args.join(" ")).not.toMatch(/invitacion|token/);
  });

  it("otra plataforma no tiene portapapeles", () => {
    expect(clipboardCommands("win32")).toEqual([]);
  });
});
