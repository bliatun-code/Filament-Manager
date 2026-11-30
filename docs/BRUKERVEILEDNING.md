# Filament Manager — brukerveiledning

[Last ned siste versjon](https://github.com/bliatun-code/Filament-Manager/releases/latest) · [English guide](USER_GUIDE.md)

Hold oversikt over filament, gjenværende vekt, utlån og lastede printerspor.

## Kom i gang

1. Last ned og åpne DMG-filen for macOS eller installasjonsfilen `.exe` for Windows fra siste versjon.
2. Legg inn filamentet ditt under **Lager → Legg til filament**.
3. Legg til printerne og plasser rullene i riktige spor.
4. Velg språk og tema under **Innstillinger → Generelt**.

## Ett bibliotek, flere måter å bruke det på

**Enkeltstående** lagrer biblioteket på denne maskinen. **Vert** deler biblioteket
med andre enheter. **Klient** kobler en annen datamaskin til verten.
Velg rollen under **Innstillinger → Bibliotek og webapp**, og la verten være på
mens andre enheter bruker biblioteket.

## Oversikt

![Oversikt](images/v0.35.0/nb/overview.png)

Se tilgjengelige ruller, lastede printere og lav beholdning samlet. Kjøpsforslagene er kollapset til du trenger dem.

## Lager

![Lager](images/v0.35.0/nb/inventory.png)

Søk eller filtrer etter materiale og farge, og åpne en rull for å se plassering og gjenværende vekt. Utlån, lokasjoner og bestillinger har egne faner i Lager.

Klikk på antallet ruller ved en lokasjon for å se hva som står der eller har lokasjonen som hjemmeplassering. Du kan søke i alle rullene som er knyttet til lokasjonen, også dem som ligger på neste side.

## Printere

![Printere](images/v0.35.0/nb/printers.png)

Plasser, bytt eller fjern ruller i printersporene. Koble en observert rull via kandidatlisten, eller legg den til fra katalogen. Vei utgående ruller uten registrert Bambu-RFID.

Ved automatisk rullbytte kan AMS anslå at den oppbrukte rullen fortsatt har for eksempel 10 g igjen. Når Bambu Live mottar printerens melding om automatisk bytte fra et kjent spor, beholder rullen plassen sin med sist registrerte vekt. Hvis meldingen uteblir, kan appen også kjenne igjen byttet når sporet går tomt og en RFID-identifisert rull av samme katalogvariant overtar innen tre minutter i samme utskrift. Plasseringen bevares etter omstart.

Hvis en avlesning viser tomt eller ukjent spor mens siste AMS-maske fortsatt viser filament der, beholder appen tildelingen til den får tydeligere informasjon. En tildelt rull på 0 g beholder også plassen sin når AMS bekrefter tomt spor, selv om selve byttet ikke ble observert.

Rullen vises under lav beholdning når vekten er innenfor den valgte grensen. Når du tar ut rullen, kan du frigjøre sporet under **Printere** eller velge **Marker som oppbrukt (tom)** i Lager. Leser AMS en annen RFID i sporet først, overtar den nye rullen plassen hvis den er registrert. En ukjent RFID frigjør den gamle tildelingen.

## Statistikk

![Statistikk](images/v0.35.0/nb/statistics.png)

Følg forbruk, lagerverdi og printerbruk. Velg en periode for å se tallene bak aktiviteten i verkstedet.

## Innstillinger

![Innstillinger](images/v0.35.0/nb/settings.png)

Velg språk, tema, grenser for lav beholdning og filamentstandarder. Aktiver Bambu Live og deling av biblioteket når du trenger det.

## Companion i nettleseren

![Companion i nettleseren](images/v0.35.0/nb/companion-desktop.png)

Aktiver Companion under Bibliotek og webapp, og åpne en parringslenke eller skann QR-koden. Godkjente nettlesere bruker samme bibliotek og kan sperres fra verten.

## Companion på nettbrett

![Companion på nettbrett](images/v0.35.0/nb/companion-tablet.png)

Bruk nettbrettvisningen til å sjekke printerspor og velge filament ved printeren. Verten må være på og tilgjengelig i lokalnettet.

## Companion på mobil

![Companion på mobil](images/v0.35.0/nb/companion-mobile.png)

Finn en rull, oppdater vekt eller håndter et utlån fra mobilen. Mister du tilgang, ber du om den på nytt og skriver inn den sekssifrede koden etter godkjenning på verten.

## Hold vektene og dataene nyttige

Oppgi **total målt rullvekt** når veieskjemaet ber om det. Programmet trekker fra
valgt tomspolevekt, så sjekk denne før du lagrer. Innkommende umerkede ruller kan
bruke registrert vekt; veiing ved uttak holder lager og printerforbruk oppdatert.

## Forny tilgang eller ta sikkerhetskopi

Godkjente nettlesere fornyes automatisk med en løpende gyldighet på ett år.
En reaktiveringskode gjelder i fem minutter og gir maksimalt tre forsøk.
Godta bare enheter du kjenner. Parringslenke og QR-kode kan fortsatt brukes.

Eksporter full sikkerhetskopi under **Innstillinger → Programvedlikehold** før du
flytter eller gjenoppretter et bibliotek. Oppdater vert og klienter sammen.
