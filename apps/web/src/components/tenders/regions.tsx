"use client";

/** Первые две цифры кода КАТО, НК РК 11-2025 (stat.gov.kz, 17.12.2026). */
const REGIONS: [string, string][] = [
  ["71", "Астана"],
  ["75", "Алматы"],
  ["79", "Шымкент"],
  ["10", "Абай"],
  ["11", "Акмолинская"],
  ["15", "Актюбинская"],
  ["19", "Алматинская"],
  ["23", "Атырауская"],
  ["63", "Восточно-Казахстанская"],
  ["31", "Жамбылская"],
  ["33", "Жетісу"],
  ["27", "Западно-Казахстанская"],
  ["35", "Карагандинская"],
  ["39", "Костанайская"],
  ["43", "Кызылординская"],
  ["47", "Мангистауская"],
  ["55", "Павлодарская"],
  ["59", "Северо-Казахстанская"],
  ["61", "Туркестанская"],
  ["62", "Ұлытау"],
];

const NAMES = new Map(REGIONS);

export function regionName(code: string): string {
  const region = NAMES.get(code.slice(0, 2));
  if (!region) return `КАТО ${code}`;
  return code.length > 2 && !/^0+$/.test(code.slice(2)) ? `${region} (${code})` : region;
}

export function placeNames(codes: string[]): string {
  return [...new Set(codes.map(regionName))].join(", ");
}

export function RegionPicker({
  value,
  onChange,
}: {
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const codes = [...NAMES.keys(), ...value.filter((code) => !NAMES.has(code))];
  return (
    <fieldset>
      <legend className="text-sm font-medium">
        Куда поставляете <span className="font-normal text-steel">(необязательно)</span>
      </legend>
      <p className="mt-1 text-sm text-steel">
        {value.length ? `Выбрано: ${value.length}` : "Ничего не отмечено — ищем по всей стране."}
      </p>
      <div className="mt-2 grid max-h-56 grid-cols-1 gap-x-4 overflow-y-auto rounded-md border border-line px-3 py-1 sm:grid-cols-2">
        {codes.map((code) => (
          <label key={code} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
            <input
              type="checkbox"
              className="size-4 accent-sky-deep"
              checked={value.includes(code)}
              onChange={(event) =>
                onChange(
                  event.target.checked ? [...value, code] : value.filter((item) => item !== code),
                )
              }
            />
            {regionName(code)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
