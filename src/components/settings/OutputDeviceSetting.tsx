import { useEffect, useState } from "react";
import { engine, type OutputDevices } from "@lib/playback";
import { loadSetting, saveSetting } from "@lib/settings";

export function OutputDeviceSetting() {
  const [devices, setDevices] = useState<OutputDevices>();
  const [error, setError] = useState<string>();

  // Listed afresh each time, since devices come and go while Graze runs.
  useEffect(() => {
    engine
      .outputDevices()
      .then(setDevices)
      .catch((error) => setError(String(error)));
  }, []);

  const saved = loadSetting("outputDevice", null);
  const chosen = devices?.chosen ?? null;
  const missing =
    chosen !== null &&
    saved?.id === chosen &&
    !devices?.devices.some(({ id }) => id === chosen);

  function choose(id: string | null) {
    if (!devices) return;
    const device = devices.devices.find((device) => device.id === id);
    saveSetting("outputDevice", device ?? null);
    setDevices({ ...devices, chosen: device?.id ?? null });
    void engine.setOutput(device?.id ?? null);
  }

  return (
    <div className="space-y-1 border-b border-zinc-800 pb-5">
      <div className="flex items-center justify-between gap-4">
        <label
          htmlFor="output-device"
          className="text-sm font-semibold text-white"
        >
          Output
        </label>
        <select
          id="output-device"
          value={chosen ?? ""}
          disabled={!devices}
          aria-describedby="output-device-description"
          onChange={({ currentTarget }) => choose(currentTarget.value || null)}
          className="w-64 truncate rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-white"
        >
          <option value="">
            {devices?.defaultName
              ? `System default (${devices.defaultName})`
              : "System default"}
          </option>
          {devices?.devices.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
          {missing && (
            <option value={chosen}>{saved.name} (not connected)</option>
          )}
        </select>
      </div>
      <p id="output-device-description" className="text-xs text-zinc-500">
        {error ??
          "Graze follows the system's output unless a device is chosen. If the chosen device is unplugged, playback pauses and moves to the system default."}
      </p>
    </div>
  );
}
