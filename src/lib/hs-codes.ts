/**
 * Fix 342. A short helper list of HS codes for reverse osmosis (RO) and water-treatment equipment, so the HS code field of an item can be
 * filled with one click. The codes are the international 6-digit Harmonized System codes (the first 6 digits are the same in the UAE, India and
 * every WCO country); the 8-12 digit national tariff lines and duty rates differ by country and are NOT included.
 * The classification of a given machine can depend on how it is built and sold (complete system or part), so these are suggestions:
 * the owner or the customs broker decides. Pure data, no database.
 */
export type HsSuggestion = { code: string; name: string; hint: string; words: string };

export const HS_SUGGESTIONS: HsSuggestion[] = [
  { code: "842121", name: "Water filtering or purifying machinery", hint: "Complete RO plant / RO skid, UF, softener, sand and carbon filter systems, UV water purifier", words: "ro reverse osmosis plant system skid desalination purifier purification filter filtration softener uf ultrafiltration uv water treatment machine" },
  { code: "842129", name: "Filtering machinery for other liquids", hint: "Industrial liquid filters that are not for water (chemical, juice, beverage)", words: "filter liquid industrial chemical beverage" },
  { code: "842139", name: "Filtering machinery for gases", hint: "Air and gas filters, not water", words: "air gas filter" },
  { code: "842199", name: "Parts of filtering / purifying machinery", hint: "RO membrane elements, membrane housings, filter cartridges, filter heads and housings, filter vessel parts", words: "membrane element housing vessel cartridge filter head part spare ro membrane filmtec cartridge sediment carbon" },
  { code: "841370", name: "Centrifugal pumps", hint: "Booster pump, feed pump, high-pressure centrifugal pump (multistage)", words: "pump booster centrifugal high pressure multistage feed" },
  { code: "841360", name: "Rotary positive displacement pumps", hint: "Gear, vane and some high-pressure rotary pumps", words: "pump rotary vane gear positive displacement" },
  { code: "841350", name: "Reciprocating positive displacement pumps", hint: "Dosing pump, piston and diaphragm pumps, plunger pumps", words: "dosing pump metering piston diaphragm plunger chemical" },
  { code: "841381", name: "Other pumps", hint: "Pumps not listed above (for example submersible pumps are 8413.70)", words: "pump other" },
  { code: "841391", name: "Parts of pumps", hint: "Pump heads, impellers, seals for pumps", words: "pump part impeller seal head" },
  { code: "848180", name: "Valves and taps (other appliances)", hint: "Solenoid valve, ball valve, control valve, pressure relief valve, check valve", words: "valve solenoid ball check relief control tap" },
  { code: "848190", name: "Parts of valves and taps", hint: "Valve bodies, actuators, parts", words: "valve part actuator" },
  { code: "850152", name: "AC motors, multi-phase, 750 W to 75 kW", hint: "Electric motor for a pump", words: "motor electric ac pump" },
  { code: "853710", name: "Control panels up to 1000 V", hint: "RO control panel, PLC cabinet, starter panel", words: "control panel plc cabinet starter electrical" },
  { code: "902610", name: "Flow meters", hint: "Water flow meter, rotameter, flow transmitter", words: "flow meter rotameter transmitter" },
  { code: "902620", name: "Pressure gauges and pressure measuring instruments", hint: "Pressure gauge, pressure transmitter, pressure switch gauge", words: "pressure gauge transmitter manometer" },
  { code: "902780", name: "Other analysing instruments", hint: "Conductivity / TDS meter, pH meter, ORP and water quality analysers", words: "tds conductivity ph orp meter analyser analyzer water quality" },
  { code: "903289", name: "Automatic regulating or controlling instruments", hint: "Controllers, level and pressure controllers (not switches)", words: "controller regulating level" },
  { code: "850440", name: "Static converters (power supply)", hint: "Power supply, rectifier for dosing or control", words: "power supply rectifier converter adapter" },
  { code: "853620", name: "Automatic circuit breakers", hint: "Breakers for panels", words: "breaker circuit mcb panel" },
  { code: "853690", name: "Other switching or connecting apparatus", hint: "Terminals, connectors, relays under 1000 V", words: "connector terminal relay switch" },
  { code: "854449", name: "Insulated electric conductors", hint: "Cables and wires up to 1000 V", words: "cable wire electric" },
  { code: "391740", name: "Plastic fittings for pipes", hint: "Elbows, tees, couplings, unions of plastic (PVC, UPVC, PP)", words: "fitting elbow tee coupling union pvc upvc pp pipe" },
  { code: "391732", name: "Plastic tubes, pipes and hoses (no fittings)", hint: "Flexible tubes and hoses of plastic, unreinforced", words: "tube tubing hose pipe plastic" },
  { code: "391723", name: "Rigid plastic pipes of polymers of vinyl chloride", hint: "PVC / UPVC rigid pipe", words: "pipe pvc upvc rigid" },
  { code: "392510", name: "Plastic tanks and reservoirs over 300 litres", hint: "Storage tank of plastic (PE, FRP) over 300 L", words: "tank reservoir storage plastic pe frp" },
  { code: "392690", name: "Other articles of plastic", hint: "Plastic parts not listed elsewhere (brackets, caps, covers)", words: "plastic part article cap cover bracket" },
  { code: "730900", name: "Steel reservoirs, tanks over 300 litres", hint: "Steel / stainless tank or vessel, not pressure-rated equipment fitted with machinery", words: "tank steel stainless vessel reservoir" },
  { code: "731010", name: "Steel tanks 300 litres or less", hint: "Small steel tank, barrel, drum", words: "tank steel small drum" },
  { code: "730719", name: "Cast steel pipe fittings", hint: "Cast fittings (use 7307.2x for stainless steel)", words: "fitting cast steel" },
  { code: "730729", name: "Stainless steel pipe fittings", hint: "Stainless fittings: elbows, tees, couplings", words: "fitting stainless steel elbow tee" },
  { code: "730690", name: "Other steel tubes and pipes", hint: "Welded steel pipe, other", words: "pipe steel tube welded" },
  { code: "732690", name: "Other articles of iron or steel", hint: "Steel frames, skid frames, supports, brackets", words: "frame skid support bracket steel" },
  { code: "401693", name: "Rubber gaskets, washers, seals", hint: "O-rings, gaskets, rubber seals", words: "o-ring gasket seal washer rubber" },
  { code: "382499", name: "Chemical products, other (antiscalant, cleaning)", hint: "Antiscalant, membrane cleaning chemicals (check the exact composition)", words: "antiscalant chemical cleaning membrane cleaner scale inhibitor" },
  { code: "250100", name: "Salt (softener salt)", hint: "Sodium chloride for softeners", words: "salt softener sodium chloride" },
  { code: "391400", name: "Ion-exchange resins", hint: "Softener resin, DI resin", words: "resin ion exchange softener deionization di" },
  { code: "380210", name: "Activated carbon", hint: "Granular or powder activated carbon", words: "activated carbon gac" },
  { code: "250590", name: "Natural sands (filter media)", hint: "Silica sand for filters", words: "sand silica filter media" },
  { code: "851610", name: "Electric water heaters", hint: "Electric heaters and immersion heaters", words: "heater electric immersion" },
  { code: "841480", name: "Air compressors and fans (other)", hint: "Compressors and blowers", words: "compressor blower fan" },
];

export function hsSuggestions(query: string, limit = 8): HsSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return HS_SUGGESTIONS.slice(0, limit);
  const words = q.split(/\s+/).filter(Boolean);
  const hay = (s: HsSuggestion) => `${s.code} ${s.name} ${s.hint} ${s.words}`.toLowerCase();
  return HS_SUGGESTIONS.filter((s) => words.every((w) => hay(s).includes(w))).slice(0, limit);
}
