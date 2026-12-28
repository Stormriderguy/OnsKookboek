# Ons Kookboek – projectopdracht

## Korte beschrijving

Ons Kookboek is een gedeelde recepten-webapp voor familie en vrienden. Iedereen die is uitgenodigd kan recepten toevoegen, bewerken en verwijderen, met ingrediënten, bereidingsstappen en foto's. Ieder heeft eigen favorieten, en je kunt filteren op maaltijd en smaak en zoeken op naam of ingrediënt.

De app draait op **Vercel**, met **Supabase** voor de database, de foto-opslag en het inloggen. Hij is gebouwd en in gebruik. Dit bestand beschrijft de basis; wat er later bij kwam (scannen met Claude, categorieën, notities, voedingswaarden, PDF, back-up, snel openen) staat in `OVERDRACHT.md`. Kijk daar voor het onderdeel dat je wijzigt. `kookboek.html` is de eerste versie, een Claude-artifact, en is alleen nog naslag.

Alle tekst in de app is Nederlands.

## Stack

- Vite + React + TypeScript (single-page app, geen server-side rendering nodig)
- `@supabase/supabase-js` voor de database, opslag en inloggen
- `@anthropic-ai/sdk` voor het scannen en de voedingswaarden, alleen in de Vercel-functies (`api/`)
- Gewone CSS met design tokens (zie Ontwerp). Geen UI-framework nodig.
- Hosting op Vercel (Hobby-plan, persoonlijk gebruik), met automatisch online zetten vanuit GitHub
- Installeerbaar als app op de telefoon: een webmanifest met naam, kleuren en icoon

## Functies

1. **Recepten bekijken**: een raster met kaarten met foto, titel, labels en bereidingstijd. Als er geen foto is, toont de kaart een gekleurd vlak met de eerste letter.
2. **Recept openen**: een detailweergave met
   - een fotogalerij (swipen)
   - ingrediënten en genummerde bereidingsstappen
   - een personenteller: de hoeveelheden rekenen mee (komma als decimaalteken, ook breuken als `1/2`)
   - de regel "Toegevoegd door … op …" en "bijgewerkt door … op …"
3. **Recept toevoegen en bewerken** in één formulier met deze velden:
   - naam (verplicht) en korte omschrijving
   - maaltijd, meerdere mogelijk: Ontbijt, Lunch, Diner, Snack, Dessert, Bijgerecht
   - smaak, meerdere mogelijk: Zoet, Zout, Hartig, Pittig, Zuur, Fris
   - soort gerecht en hoofdingrediënt, meerdere mogelijk (lijsten in `src/types.ts`)
   - bereidingstijd in minuten en aantal personen
   - ingrediënten als rijen van hoeveelheid, eenheid en naam. Eenheden: g, kg, ml, dl, l, el, tl, snufje, stuk(s), teen, blik, bos, plak, kopje, naar smaak.
   - bereidingsstappen als losse regels; rijen en stappen kun je toevoegen en verwijderen
   - foto's: meerdere per recept
   - notities (vrij tekstveld)
4. **Recept verwijderen**, met een bevestiging in de pagina zelf (geen `confirm()`). De foto's van het recept worden mee verwijderd.
5. **Favorieten per persoon**: een hartje op de kaart en in de detailweergave, en een filter "Favorieten".
6. **Zoeken en filteren**: zoeken op titel, omschrijving, ingrediënten en notities; filteren op maaltijd (één tegelijk), smaak (meerdere, alle moeten kloppen), soort gerecht, hoofdingrediënt, wie het toevoegde en favorieten; sorteren op nieuwste, A–Z of snelste.
7. **Live bijwerken**: als iemand anders iets toevoegt of wijzigt, zie je dat zonder te herladen (Supabase Realtime op de tabel `recipes`).

## Inloggen

- Er is één gezamenlijke toegangscode die de eigenaar uitdeelt en instelt met `select public.set_access_code('...');` in de SQL Editor. Geen e-mails of wachtwoorden.
- Wie de code heeft, vult in de app de code, de voornaam en de achternaam in. Technisch: Supabase anonymous sign-in, daarna de RPC `join_cookbook(code, naam)` die de code controleert en het profiel aanmaakt (max. 10 foute pogingen per gebruiker). Bestaat die volledige naam al, dan neemt dit apparaat dat account over, met favorieten en recepten.
- Daarna blijft de persoon op dat apparaat ingelogd; er is geen uitlogknop. Op een nieuw apparaat vult diegene de code en dezelfde naam opnieuw in.
- In Supabase staan "Allow new users to sign up" en "Allow anonymous sign-ins" aan. Toegang tot de gegevens loopt via `public.is_member()` (= heeft een profiel): alleen leden zien en wijzigen recepten, favorieten en foto's.
- De naam wordt getoond bij "Toegevoegd door".

## Datamodel (Supabase)

Het schema staat in `supabase/schema.sql`; dat bestand is leidend. De eigenaar plakt het in één keer in de SQL Editor en doet dat na elke wijziging opnieuw, dus het moet veilig opnieuw kunnen draaien.

- `profiles`, `recipes`, `favorites`: namen, recepten en favorieten per persoon. `recipes.ingredients` is `[{qty, unit, name}]`; `recipes.photos` bevat paden in de bucket `recipe-photos`.
- `access_code`, `join_attempts`, `scan_usage`: de toegangscode, foute pogingen en de daglimiet voor scannen.
- `nevo`, `recipe_nutrition`: de voedingswaarden.
- `photo_choices`: welke passende foto's er na een scan te zien waren en welke gekozen is.
- Bucket `kookboek-backup`: de wekelijkse back-up van recepten en foto's. Verandert er een tabel met gegevens van gebruikers, neem die dan ook op in `api/_lib/backup.ts` en `scripts/herstel.mjs`.

Beveiliging (Row Level Security op alle tabellen):

- `recipes`: leden mogen lezen en toevoegen; alleen wie het recept plaatste (`created_by`) mag het wijzigen en verwijderen.
- `favorites`: iedere gebruiker mag alleen zijn eigen rijen lezen en schrijven.
- `profiles`: leden mogen lezen; aanmaken gaat alleen via `join_cookbook`.
- Storage-bucket `recipe-photos`: alleen leden mogen uploaden en verwijderen. Lezen is openbaar, zodat foto's eenvoudig laden; wie de exacte link heeft, kan een foto zien.
- Zet Realtime aan voor de tabel `recipes`.

## Foto's

- Verklein foto's in de browser vóór het uploaden: maximaal 1600 px aan de langste kant, JPEG, kwaliteit 0,85. Zo blijft het binnen de gratis 1 GB opslag van Supabase.
- Toon een "Uploaden…"-tegel zolang een upload loopt, en blokkeer opslaan tot alle uploads klaar zijn.
- Als iemand een foto uit een recept haalt of het bewerken annuleert, verwijder dan de foto's die niet meer gebruikt worden uit de bucket.

## Ontwerp

De opbouw komt uit `kookboek.html`; de kleuren en lettertypes zijn op 8 november 2026 vervangen door stijl A, "oudroze en salie", voor een zachtere, vrouwelijkere uitstraling.

- **Kleuren**: oudroze als hoofdkleur, saliegroen voor smaaklabels en frambozenrood voor favorieten en verwijderen, op een zacht roze-wit. Er is ook een donker thema (taupe-roze achtergrond met bessenrode kaarten, zacht roze en salie) dat de systeeminstelling volgt, met een dag/nachtknop in de kopbalk om zelf te kiezen. De tokens staan bovenaan in `src/styles.css` (de namen `--basil`, `--saffron` en `--tomato` zijn gebleven uit de eerste versie).
- **Lettertypes**: Fraunces voor koppen (de titel cursief) en Nunito voor tekst (Google Fonts).
- **Opbouw**: een vaste kopbalk met zoekveld en de knoppen "Filters" en "+ Recept". De filters staan in een uitklapmenu; actieve filters staan als knopjes onder de kopbalk. Recepten openen als een venster over de pagina.
- **Mobiel eerst**: alles moet goed werken op een telefoon van 375 px breed, zonder horizontaal scrollen.
- **Toegankelijkheid**: zichtbare focus, labels op alle velden, en rekening houden met `prefers-reduced-motion`.

## Omgevingsvariabelen

```
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
```

Voorbeeld: `.env.example`. `ANTHROPIC_API_KEY` en `CRON_SECRET` staan alleen in Vercel; `SUPABASE_SECRET_KEY` staat in Vercel en, voor `npm run nevo` en `npm run herstel`, lokaal in `.env`. Zet nooit `VITE_` voor deze drie. Echte sleutels horen niet in Git.

## Dit moet blijven werken

- Met de gezamenlijke code en je voor- en achternaam kom je erin en blijf je ingelogd; zonder de juiste code zie je niets.
- Een recept met ingrediënten, stappen en twee foto's toevoegen, bewerken en verwijderen werkt.
- Een tweede gebruiker ziet een nieuw recept zonder te herladen.
- Favorieten zijn per persoon en blijven bewaard na opnieuw inloggen.
- De filters, het zoeken, het sorteren en de personenteller werken.
- De app werkt in een licht en een donker thema, en op een telefoon.
- `npm run build` slaagt zonder fouten, en de app draait op Vercel.

`README.md` is voor de eigenaar: in eenvoudig Nederlands, met de stappen die de eigenaar zelf moet doen.

## Later aanpassen

De recepten en foto's staan in Supabase en niet in de code. Wijzigingen aan de app raken dus nooit de data. Elke push naar GitHub zet Vercel automatisch online, en in Vercel kun je met één klik terug naar een eerdere versie.
