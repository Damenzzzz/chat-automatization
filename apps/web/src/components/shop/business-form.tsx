"use client";

import { useState, type FormEvent } from "react";

import { SelectField, TextField } from "@/components/ui/field";
import { FormFooter } from "@/components/ui/form-footer";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { useNiches } from "@/lib/niches";

function draftOf(shop: Schemas["ShopOut"]) {
  return {
    name: shop.name,
    niche: shop.niche ?? "",
    city: shop.city ?? "",
    links: {
      instagram: shop.links.instagram ?? "",
      website: shop.links.website ?? "",
      two_gis: shop.links.two_gis ?? "",
      kaspi: shop.links.kaspi ?? "",
    },
  };
}

export function BusinessForm({
  shop,
  saveLabel,
  onDone,
  showSaved,
}: {
  shop: Schemas["ShopOut"];
  saveLabel: string;
  onDone: (shop: Schemas["ShopOut"]) => void;
  showSaved?: boolean;
}) {
  const { titles } = useNiches();
  const [base, setBase] = useState(() => draftOf(shop));
  const [draft, setDraft] = useState(base);
  const { name, niche, city, links } = draft;
  const [busy, setBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);

  function change(patch: Partial<typeof draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setSaved(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setNameError("Введите название магазина (от 2 символов).");
      return;
    }
    setNameError(null);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await unwrap(
        api.PATCH("/shop", {
          body: {
            name: cleanName,
            niche: niche || null,
            city: city.trim() || null,
            links: {
              instagram: links.instagram.trim() || null,
              website: links.website.trim() || null,
              two_gis: links.two_gis.trim() || null,
              kaspi: links.kaspi.trim() || null,
            },
          },
        }),
      );
      const next = draftOf(result);
      setBase(next);
      setDraft(next);
      setSaved(true);
      onDone(result);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const link = (key: keyof typeof links) => (event: { target: { value: string } }) =>
    change({ links: { ...links, [key]: event.target.value } });

  return (
    <form onSubmit={submit} className="flex max-w-2xl flex-col gap-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          className="sm:col-span-2"
          label="Название магазина"
          hint="Так бот будет представляться покупателям."
          required
          minLength={2}
          maxLength={200}
          value={name}
          error={nameError}
          onChange={(event) => {
            change({ name: event.target.value });
            if (nameError) setNameError(null);
          }}
        />
        <SelectField
          label="Что продаёте"
          value={niche}
          onChange={(event) => change({ niche: event.target.value })}
        >
          <option value="">Выберите</option>
          {[...new Set([...titles, ...(shop.niche ? [shop.niche] : [])])].map((item) => (
            <option key={item}>{item}</option>
          ))}
        </SelectField>
        <TextField
          label="Город"
          maxLength={100}
          value={city}
          onChange={(event) => change({ city: event.target.value })}
        />
      </div>
      <fieldset className="grid gap-5 sm:grid-cols-2">
        <legend className="mb-3 font-medium">Где вас найти, если есть</legend>
        <TextField
          label="Instagram"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="@pion.almaty"
          value={links.instagram}
          onChange={link("instagram")}
        />
        <TextField
          label="Сайт"
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="pion.kz"
          value={links.website}
          onChange={link("website")}
        />
        <TextField
          label="2GIS"
          placeholder="Ссылка на карточку"
          value={links.two_gis}
          onChange={link("two_gis")}
        />
        <TextField
          label="Kaspi"
          placeholder="Ссылка на магазин"
          value={links.kaspi}
          onChange={link("kaspi")}
        />
      </fieldset>
      <FormError error={error} />
      <FormFooter
        dirty={Boolean(showSaved) && dirty}
        busy={busy}
        saved={showSaved && saved}
        saveLabel={saveLabel}
        onReset={() => {
          setDraft(base);
          setNameError(null);
        }}
      />
    </form>
  );
}
