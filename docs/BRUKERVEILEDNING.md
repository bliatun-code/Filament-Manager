# Filament Manager — brukerveiledning

[Last ned siste versjon](https://github.com/bliatun-code/Filament-Manager/releases/latest) · [English guide](USER_GUIDE.md)

Hold oversikt over filament, gjenværende vekt, utlån og lastede printerspor.

[Sjekk filament før utskrift](#sjekk-filament-før-utskrift) · [Sammenlign forbruk og lagertrekk](#hvorfor-forbruk-og-lagertrekk-kan-være-ulike) · [Skriv ut på en annen skriver](#lag-flere-av-samme-modell) · [Administrer sikkerhetskopier](#automatiske-sikkerhetskopier)

## Kom i gang

1. Last ned og åpne DMG-filen for macOS eller installasjonsfilen `.exe` for Windows fra siste versjon.
2. Legg inn filamentet ditt under **Lager → Legg til filament**.
3. Legg til printerne og plasser rullene i riktige spor.
4. Velg språk og tema under **Innstillinger → Generelt**.

### Fra filamentprøver til en palett

Passer kritthvitt eller varmhvitt best til mørkegrønt? Legg fram fargeprøvene fra Bambu Lab eller prøver du har skrevet ut selv. I **Lager → Mer → Fargekart** ser du hvilke kombinasjoner du kan lage med rullene du har.

Slå på **Printstruktur** ved siden av antall ruller for å se topplaget på en simulert utskrift. Fargekartet bruker materialtype og filamentnavn til å gjenkjenne matt, silke og metallic. Andre varianter får standardstruktur. Den lille prøven ved HEX-koden viser den flate originalfargen. Appen husker valget på denne enheten for det aktive biblioteket.

Et lagikon på fargeruten betyr at flere overflater har samme fargekode. Velg ruten for å sammenligne dem side om side. Søk etter for eksempel `Silk` for å se bare rullene som passer søket. Sjekk en fysisk prøve hvis glansen er viktig.

1. Velg et materiale, for eksempel **PLA**. Ruller med samme fargekode vises i én rute. Hvis vekten er kjent for alle rullene i ruten, ser du hvor mange gram du har igjen til sammen. Velg en ensfarget rute for å se hver enkelt rull og lignende nyanser.
2. Åpne **Palett**. Den første fargen blir bakgrunnen. Velg inntil tre andre farger og prøv **Fjell**, **Fyrtårn** eller **Planet**. Velg **Roter fargene** for å se hvordan motivet endrer seg når fargene bytter plass.
3. Velg **Inspirer meg** for å sammenligne forslag som **Natur** og **Retro** på samme motiv. Du trenger minst to ensfargede ruller med ulik farge i utvalget. Trykk på et forslag for å prøve det. **Nye forslag** vises når det finnes flere kombinasjoner.
4. Sammenlign de fysiske prøvene i lyset der utskriften skal stå. En matt og en blank hvitfarge kan se like ut på skjermen. Gi paletten et navn og velg **Lagre**. Du finner den igjen under **Mine paletter** på samme enhet i samme bibliotek.

> **Skriv rullnummeret fra Filament Manager på prøver du lager selv.** Vises rullen som `#123456` i appen, søker du etter `123456` i **Fargekart**. Tøm søkefeltet for å få tilbake de andre fargene.

Se [skjermbildene av fargekartet og palettforslagene i den engelske veiledningen](USER_GUIDE.md#from-filament-swatches-to-a-palette).

Velg **Min modell** ved siden av de tre motivene for å [prøve paletten på din egen 3MF-fil](#color-studio).

I **AMS-studio** fyller du inn hvor mange gram du trenger av hver farge. Gi planen et navn og velg **Lagre prosjekt**. **AMS-planer** (kalt **Projects** på det engelske skjermbildet) teller bare lagrede planer for AMS-sporene. Planen endrer ingenting på skriveren.

## Ett bibliotek, flere måter å bruke det på

**Enkeltstående** lagrer biblioteket på denne maskinen. **Vert** deler biblioteket
med andre enheter. **Klient** kobler en annen datamaskin til verten.
Velg rollen under **Innstillinger → Bibliotek og Companion**, og la verten være på
mens andre enheter bruker biblioteket.

### Kontroller bibliotek og byggnummer

Åpne **Innstillinger → Bibliotek og Companion → Bibliotekstatus**. På klienten ser du både vertens og klientens versjon og byggnummer. De kan ha samme versjon og likevel være ulike bygg. Velg **Oppdater** for å sjekke på nytt. En tidligere lagret versjon er merket som sådan. Hvis verten er eldre og mangler støtte for bibliotekstatus, oppdaterer du verten først.

Se etter **Testbygg**, **Offisielt bygg** eller **Lokalt bygg** ved hver enhet. Eldre enheter kan vise **Ukjent byggtype**. Selv om vert og klient har samme testbygg, kan begge mangle den offisielle utgivelsen.

Velg **Se etter oppdateringer** under **Innstillinger → Generelt → Oppdateringer**. Når du ser **Offisielt bygg tilgjengelig**, kan du installere det selv om versjonsnummeret er uendret. På klienten viser **Appversjoner** under **Bibliotek og Companion** hvilken enhet det gjelder. Oppdater verten først, deretter hver klient.

Kontroller enhetsnavn og de siste åtte tegnene i bibliotek-ID-en før du gjør store endringer. Oversikten viser prosjekter utenom papirkurven, prosjektbilder, lagrede 3MF-kopier, arkiverte brett, printere og status for automatisk sikkerhetskopiering. På verten ser du også sist rapporterte byggnummer for tilkoblede skrivebordsklienter som har meldt det inn siden oppstart.

Når automatisk sikkerhetskopiering er på, får du et varsel på **Oversikt** hvis en kopi mislykkes eller det har gått 48 timer uten en vellykket kopi. Velg **Bibliotekstatus** for å sjekke siste kopi og [administrere sikkerhetskopier](#automatiske-sikkerhetskopier). Når alt er i orden eller planen er slått av, vises ingen advarsel.

## Oversikt

Se tilgjengelige ruller, lastede printere og lav beholdning samlet. Kjøpsforslagene er kollapset til du trenger dem.

### På denne dagen

Når du har godkjente utskrifter fra samme dato i tidligere år, viser **Oversikt** et minnekort. Bruk pilene for å bla mellom prosjekter og år. **Prosjektalbum** åpner prosjektet i den aktuelle måneden.

Kortet henter historikken fra prosjekter i det aktive biblioteket, også arkiverte runder. Antall, filament og utskriftstid gjelder godkjente utskrifter den dagen. Skriverjobber følger lokal sluttdato og manuelle utskrifter følger registreringsdatoen. Bildet tilhører prosjektet og kan være tatt senere.

### Kontrollrom

Velg en skriver i sidefeltet på **Oversikt** for å se tildelte ruller og utskriftshistorikk. Oversikten viser én skriver om gangen og husker valget for dette biblioteket når du åpner appen igjen. For en skriver med Bambu Live ser du også fremdrift og temperaturer.

Har du flere skrivere, kan du åpne **Innstillinger → 3D-printere → Printerrekkefølge** og flytte dem med pilene. **Oversikt** og **Printere** bruker samme rekkefølge. Endringene lagres automatisk for dette biblioteket på denne enheten. Velg **Standardrekkefølge** for å vise skriverne i rekkefølgen de ble lagt til.

[![Modellbilde og fremdrift for utskriften på Borealis, med forbruksgrafen under skriverkortet](images/v0.60.0/nb/overview.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/overview.png)

Modellbilder og kamera er slått av som standard for hver skriver. Du kan endre innstillingen på verten eller på en enkeltstående maskin. På en paret skrivebordsklient er avkrysningsboksen låst.

1. Åpne **Innstillinger → 3D-printere** og velg **Rekonfigurer** ved siden av skriveren.
2. Kryss av for **Aktiver live-status** under **Live Bambu-status**.
3. Velg **Modell og kamera** og deretter **Lagre endringer**. Hvis valget heter **Modellbilde**, kan du se forhåndsvisningen av platen på denne skriveren.
4. Har du en skriver med lokal video, slå på **LAN Only Liveview** på skriverens berøringsskjerm. Skriveren kan fortsatt bruke skyen. Du trenger ikke å slå på generell LAN-modus.

**Modell** viser et bilde av det aktive brettet fra utskriftsfilen. Når skriveren er ledig, kan appen vise det lagrede bildet av det siste vellykkede brettet. Hvis skriveren fortsatt viser 100 %, men har fjernet filopplysningene, må jobbnavnet og de gjenværende opplysningene stemme med den fullførte jobben. Under **Utskriftshistorikk** ser du når den siste jobben ble avsluttet.

Åpne **Kamera** i **Oversikt** ved å trykke på modellbildet eller kameraknappen. Bruk forstørrelsesknappen for å se mer av bildet.

| Skriver | Hva du ser i **Kamera** |
| --- | --- |
| X1, X1 Carbon, X1E, P2S, P3C, X2D, H2D, H2D Pro, H2S, H2C og H3C | **Direkte** viser lokal H.264-video via RTSPS når **LAN Only Liveview** er på. På eldre systemer kan du få en serie stillbilder. |
| P1P, P1S, A1 og A1 mini | Du får et stillbilde med tidspunkt. Velg **Direkte** for fortløpende bilder. |

Velg **Manuell** og trykk på **Oppdater** for å hente ett bilde, eller velg 10, 30 eller 60 sekunder mellom bildene. Automatisk oppdatering tar pause når du forlater kameravisningen eller skjuler vinduet. Filament Manager lagrer ingen kameraopptak.

[![Kamerabilde av en hvit utskrift på byggeplaten](images/v0.60.0/nb/overview-camera.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/overview-camera.png)

For å se RTSPS-video på en paret skrivebordsklient må du oppdatere både verten og klienten til 0.51.0 eller nyere.

En paret skrivebordsklient henter video og bilder fra verten. Skriverens tilgangskode blir på verten. Så lenge det samme klientvinduet er åpent, gjenopptar Oversikt visningen og intervallet du valgte når verten blir tilgjengelig igjen.

Når verten har mye å gjøre, kan livevideoen gå litt saktere en stund for å gi oppdateringer av biblioteket forrang. Klokkeslettet under bildet viser når det ble tatt. Klienten øker hastigheten igjen automatisk når belastningen går ned. Du kan la kameraet stå åpent.

Når verten ber klienten vente, kan **Oversikt** vise den sist bekreftede forbindelsen som grønn i opptil 15 sekunder. Ved lengre ventetid viser appen at direkteoppdateringer er utilgjengelige. Problemer med sammenkoblingen vises med én gang. Ved gjentatte forsinkelser bør du [sjekke begge byggnumrene](#kontroller-bibliotek-og-byggnummer). Forbedringene for video og tilkobling krever versjon 0.59.0 eller nyere på begge maskinene.

**Personvern på nettverket.** RTSPS krypterer videoen mellom skriveren og verten. Klienten bruker den eksisterende forbindelsen til biblioteket. Hvis vertsadressen bruker HTTP, sendes bildene ukryptert mellom verten og klienten. Bruk et [privat nettverk du stoler på](../SECURITY.md#trusted-lan-companion-safeguards).

#### Ser du temperaturer, men ingen bilder?

- **Bildevisningen mangler.** Sjekk at **Modellbilde** eller **Modell og kamera** er slått på for den valgte skriveren. Bruker du en klient, sjekk forbindelsen til verten og kontroller innstillingen på verten.
- **Modellbildet mangler.** På nyere skrivere kan programvaren kreve ekstern lagring for å dele utskriftsfilen. Sett inn et SD-kort eller en USB-enhet som skriveren støtter. Slå på **Print Options → Store Sent Files on External Storage** hvis valget finnes. Innstillingen kan også påvirke tilgang til beregnet filamentforbruk og platetype.
- **Kamerabildet mangler.** På en skriver med lokal video må **LAN Only Liveview** være på. Sjekk at verten når skriveren i lokalnettet. Velg **Kamera → Oppdater**. Ved innloggingsfeil må du kontrollere skriverens tilgangskode på verten. Hvis appen ber deg sjekke skriverens identitet, bekreft at du har riktig skriver før du godkjenner den.
- **Appen kan ikke lese kamerastrømmen.** `RTSP PLAY` betyr at verten fikk problemer med å starte videoen. `RTP` betyr at appen fikk problemer med å lese videopakkene. Prøv **Kamera → Oppdater**. Oppgi teksten i parentes, skrivermodellen og appversjonen på vert og klient hvis feilen vedvarer. Hold tilgangskoden privat.
- **Appen ber deg sjekke H.264-støtte.** Sjekk avspilling på enheten der du åpnet kameraet. Hvis verten kan vise videoen, men klienten ikke kan, har du avgrenset problemet til klienten eller forbindelsen til verten.

#### Bruker du også Home Assistant?

[ha-bambulab](https://github.com/greghesp/ha-bambulab/blob/main/docs/setup.mdx#printer-requirements) bruker samme **LAN Only Liveview**-innstilling. Du kan fortsatt bruke Bambu Handy og Bambu Studio via skyen. Ekstern lagring gjelder utskriftsfilen. Du trenger verken Home Assistant eller en egen videospiller for å åpne kameraet i Filament Manager.

## Lager

[![Rullkort med farger, plassering og gjenværende vekt](images/v0.60.0/nb/inventory.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/inventory.png)

Søk eller filtrer etter materiale og farge, og åpne en rull for å se plassering og gjenværende vekt. Under **Sorter etter** velger du navn, sist endret, gjenværende vekt eller plassering. Appen husker valget på denne maskinen. Utlån, lokasjoner og bestillinger har egne faner i Lager. Under **Mer → Fargekart** kan du [sammenligne filamentprøver og lagre en palett](#fra-filamentprøver-til-en-palett).

I skrivebordsappen og Companion kan du skrive søkeordene i valgfri rekkefølge. Med `blue PETG hylle` finner du for eksempel en PETG-rull i fargen «Deep Blue» på «Hylle 2». Har du flere like ruller, kan du legge til rullreferansen, for eksempel `#100003`. Det fungerer også når du velger rull til en printer eller et utlån. I utlånshistorikken kan du kombinere referansen med navnet på låntakeren. Lagersøket finner også batchkoden og leverandørreferansen som er lagret på rullen. Ordene kan stå i valgfri rekkefølge i innkjøp, statistikken og **Fargekart** også. I Prosjekter søker appen først etter teksten slik du skrev den. Gir den ingen treff, kan ordene stå i valgfri rekkefølge også der.

Klikk på antallet ruller ved en lokasjon for å se hva som står der eller har lokasjonen som hjemmeplassering. Du kan søke i alle rullene som er knyttet til lokasjonen, også dem som ligger på neste side.

### Legg til et annet merke i katalogen

1. Åpne **Innstillinger → Filamentkatalog → Legg til merke** og velg et merke. Appen viser hvilke farger som mangler i katalogen din.
2. Velg **Legg inn … farger** for å legge inn alle sammen. Filament som allerede ligger i katalogen, beholder navn, farge og vekt.
3. Når du legger til en rull, velger du **Andre merker** som leverandørkilde for å finne dem.

Fargene kommer fra [Open Filament Database](https://openfilamentdatabase.org), som vedlikeholdes av frivillige. Noen merker har ingen farger der ennå. Slike ruller legger du inn under **Generisk**. Appen henter bare filament på 1,75 mm, og katalogen har plass til 5000 filamenter. Bambu og eSUN oppdateres under **Oppdatering av leverandørkatalog**. I Companion legger du inn ruller fra andre merker manuelt.

På en klient legges merket inn i katalogen på verten. Hvis forbindelsen brytes før verten svarer, velger du merket på nytt for å se om noe fortsatt mangler.

### La katalogen rette foreslåtte farger igjen

Versjon 0.60.0 og eldre lagret farger fra **Autoutfyll synlige manglende fargeprøver** som dine egne endringer. Derfor hoppet katalogoppdateringer over disse filamentene. Hvis katalogen din har slike filamenter, får du beskjed under **Innstillinger → Filamentkatalog → Fargeprøver**.

1. Velg **Gå gjennom farger**. For hvert filament ser du hva som blir endret, for eksempel ny farge eller vekt.
2. Kryss av for filamentene katalogen kan oppdatere. Ikke velg filamenter der du selv har endret navn, vekt eller produktside. Katalogoppdateringer erstatter også vekten og produktsiden.
3. Velg **Tillat oppdatering av … filamenter**. Farger som følger med appen, blir fylt inn med en gang. De andre kan bli endret neste gang du oppdaterer leverandørkatalogen.

### Bruk lagerfargene i Bambu Studio på Mac

1. Velg **Mer → Eksporter fargepalett til Bambu Studio** i Lager. Du får én `.clr`-fil per merke i en ny mappe under **Nedlastinger**. Eksporten bruker alle tilgjengelige ruller, også de som står i en printer, uavhengig av søk og filtre. Like ruller deler fargeoppføring.
2. Åpne AMS-sporet i Bambu Studio, velg materialprofil, og trykk **+** i fargevelgeren. Velg **Fargepaletter → … → Åpne…** og åpne filen for merket, for eksempel `Filament Manager - eSUN.clr`.
3. Velg filamentet ved navn og bekreft. For en tofarget rull som **PLA-Silk Magic · Gold Silver** kan du velge en av de to lagrede fargekodene. Live MQTT bruker fargen sammen med materialprofilen når det leter etter rullen i lageret.

Du kan også eksportere filene på Windows og ta dem med til en Mac. Bambu Studio på Mac åpner navngitte paletter i [fargevelgeren i macOS](https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/DrawColor/Concepts/AboutColorLists.html).

## Printere

[![Aurora med AMS 3P og Borealis som skriver ut med hvit PLA fra AMS-spor 3](images/v0.60.0/nb/printers.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/printers.png)

### Finn en rull på P3C eller H3C

Se på AMS-en forfra. **Printere** og Companion viser de samme to radene. Trykk på et nummer for å gå rett til handlingene for det sporet. Tomme plasser beholder nummeret sitt. Den eksterne rullholderen (EXT) står for seg.

| Skriver | Bakerste rad | Fremste rad |
| --- | --- | --- |
| P3C med AMS 3P | 2 · 4 · 6 | 1 · 3 · 5 · 7 |
| H3C med AMS 3H | 2 · 4 · 6 · 8 | 1 · 3 · 5 · 7 · 9 |

Med Bambu Live kan du se om hvert **PrintTool** er parkert eller sitter i skrivehodet. Åpne sporet for å se dysediameter og slitasje når skriveren rapporterer dem. Slitasje vises med verdien fra skriveren.

**Ingen PrintTool** beskriver verktøyet. En rull med filamentprofil kan fortsatt vises uten RFID. Hvis du har fem ruller og to tomme spor uten verktøy, viser oversikten **5 / 7**. En manglende verktøyopplysning alene fjerner aldri en tildelt rull.

Når AMS-en rapporterer relativ luftfuktighet, vises den i prosent sammen med temperaturen. På enheter som bare rapporterer et fuktighetsnivå, ser du fortsatt nivået.

### Sett inn eller identifiser en rull

Åpne sporet under **Printere**. Bruk **Velg rull** for et ledig spor, **Bytt rull** for å endre tildelingen eller **Tomt spor** i rullvelgeren for å legge rullen tilbake på lager. Alle tre valgene beholder registrert vekt. Når du selv velger en rull uten RFID, husker appen valget for den aktuelle AMS-palettfargen. Tømmer du sporet selv, venter appen på tegn til et fysisk bytte før den tildeler en umerket rull på nytt.

En fersk avlesning av en registrert RFID identifiserer rullen automatisk. Leser AMS en ny, uregistrert RFID, frigjøres den gamle tildelingen. Velg **Koble observert rull** for å registrere brikken.

- **Rullen finnes på lager.** Søk blant forslagene under **Lager** og sjekk rullreferanse, farge og restvekt. Velg **Lagre RFID** for å koble brikken til den eksisterende rullen og tildele den til sporet.
- **Ny rull.** Åpne **Bambu-katalog** og søk etter materiale, farge eller filamentkode. Sjekk startvekten før du bekrefter, særlig for en prøverull. Når du bekrefter, opprettes én rull med den avleste RFID-en og tildeles sporet. Et ferskt AMS-estimat gir rullen en restvekt i gram.

Når AMS rapporterer **PLA-S**, kan du få forslag om både **Support for PLA** og **Support for PLA (New Version)**. Produktnavnet alene sier ikke om du allerede har registrert rullen. Sjekk **Lager** først.

### Gjenkjenn en rull uten RFID

Selv uten RFID kan AMS rapportere filament-ID-en for profilen som er valgt i sporet. Filament Manager kjenner igjen 103 systemmaterialer fra Bambu Studio, også på en vert uten Studio installert. Samme ID gjelder på tvers av skrivere og dysestørrelser som støtter materialet. Verten kan også slå opp egendefinerte profiler som er lagret lokalt eller delt fra en paret klient. Studio kan være lukket.

Systemprofilen `GFL03` angir for eksempel eSUN PLA+. Hvis Beige er den eneste tilgjengelige rullen i denne serien som passer palettfargen, kan appen tildele Beige automatisk.

#### Del egendefinerte profiler med verten

Oppdater både verten og den parede skrivebordsklienten til 0.52.0 eller nyere før du deler profiler.

Har du Bambu Studio på Mac-en og biblioteket på en Windows-PC, kan du dele filamentprofilene fra Mac-en. Da kan verten for eksempel skille hvit eSUN PETG+HS fra hvit PETG Basic selv når fargene ser like ut.

1. Åpne **Innstillinger → Bibliotek og Companion → Filamentprofiler fra Bambu Studio** på den parede klienten. Sjekk vertsnavnet og listen. Like profiler for flere dysestørrelser vises én gang.
2. Velg **Del profiler**. Verten får en kopi av profil-ID, navn, produsent og materiale. Det er disse feltene du ser i listen. Temperaturer, utskriftsinnstillinger og kontofiler blir på klienten. Verten kan bruke kopien når klienten er avslått. Du kan se hva verten har mottatt ved å åpne samme panel der.
3. Etter endringer i Studio velger du **Oppdater** for å lese listen på nytt, så **Oppdater profiler** for å erstatte kopien på verten. **Stopp deling** fjerner kopien fra denne klienten hos verten. Originalene i Studio blir liggende.

Hvis samme ID viser til ulike produkter, vises ID-en i panelet og appen venter med å bruke den. En opphevet paring fjerner klientens bidrag. Del profilene på nytt etter gjenoppretting av biblioteket på en ny vert.

#### Når bare én rull passer

Hvis skriveren er ledig og rapporterer en ukjent egendefinert profil uten RFID, kan appen fylle et ledig spor når bare én tilgjengelig rull passer materialet og fargen. Det krever en fersk, fullstendig avlesning. Nærliggende farger kan passe selv om HEX-kodene er ulike. En kjent produktserie avgrenser alltid valget. Ruller fra Bambu, ruller med RFID og ruller som er utlånt, innlånt, tomme eller i bruk et annet sted, går ut av denne vurderingen.

**Valgt automatisk** ved rullreferansen viser at appen har gjort et anslag. Hvis den virkelige rullen mangler i lageret, velg **Printere → Bytt rull → Tomt spor**. Registrer så rullen og velg den i sporet. Appen beholder den registrerte vekten og respekterer valget når AMS gjentar samme avlesning. Dette endrer bare biblioteket.

#### Generic-profiler og rullvalg

Med en innebygd Generic-profil og en fersk AMS-melding uten RFID sammenligner Filament Manager rapportert materiale, variant og farge med tilgjengelige ruller fra andre produsenter enn Bambu. For profilene nedenfor må rullen ha én lagerfarge med en avstand på høyst 13 fargepoeng fra AMS-fargen. Appen kan tildele et ledig spor automatisk når bare én rull passer. Se [listen over de 30 innebygde Generic-profilene med filament-ID](development/ARCHITECTURE.md#built-in-generic-filament-ids).

Hvis flere ruller passer, kan appen velge en påbegynt rull når alle kandidatene er samme produkt og farge og lageret viser at alle de andre er fulle og ubrukte. Har du to identiske kilosruller, én med 200 g igjen og én ubrukt med 1 000 g, velger appen rullen med 200 g. Hvis ulike produkter passer, flere ruller er påbegynt eller det er usikkert hvilke som er brukt, velger du den fysiske rullen etter referansen i rullvelgeren.

| Bambu Studio-profil | Eksempel |
| --- | --- |
| Generic PLA (`GFL99`) | Appen kan velge eSUN PLA-Marble Grey automatisk. Hvis Metal Silver også passer til den rapporterte gråfargen, foreslås begge rullene. |
| Generic PETG (`GFG99`) | En blå eSUN PETG+HS kan være kandidat sammen med vanlig PETG i den valgte fargen. |
| Generic TPU (`GFU99`) | En svart TPU 95A kan passe. For samme farge i **Generic TPU for AMS** (`GFU98`) eller **Generic TPU (2,85 mm)** (`GFU97`) leter appen etter den tilsvarende varianten. |
| Generic PETG HF (`GFG96`) | En rød eSUN PETG+HS passer til denne profilen. Appen vurderer PETG merket HF, High Flow, PETG+HS eller High Speed. En PETG-CF-rull i samme farge hører til profilen Generic PETG-CF (`GFG98`). |
| Generic ABS (`GFB99`) | For Print With Smile ABS Matte Black med lagerfargen `#232323` er AMS-fargen `#000000` utenfor grensen, mens `#1A1A1A` er innenfor. Sjekk hvilken farge Live-diagnostikken har mottatt hvis en rull mangler blant forslagene. |
| Generic PLA High Speed (`GFL95`) | Tre påbegynte, svarte eSUN PLA+HS-ruller med samme lagerfarge gir tre kandidater. Sporet venter på ditt valg selv om én rull har færre gram igjen enn de andre. |

**Generic PLA Silk** (`GFL96`) sammenligner også delfargene på Silk-ruller fra ulike produsenter. For eSUN PLA-Silk Magic Gold Silver kan både gull- og sølvfargen identifisere rullen. For ulike Silk-produkter krever automatisk valg en fargeavstand på høyst 13 poeng og et forsprang på minst fire poeng til neste kandidat. Velger du **eSUN PLA Silk** i Studio, hvis du har lagt inn den profilen, avgrenses søket til eSUN.

#### Når sporet viser en tidligere rull

Når skriveren er ledig, kan en fersk AMS-profil vise at rullen i sporet er byttet. Hvis AMS for eksempel oppgir eSUN PLA Matte og den forrige rullen var eSUN PLA+, går den gamle rullen tilbake på lager selv om fargene ligner. En klar kandidat kan overta sporet automatisk. Når flere ulike farger passer og de to beste kandidatene ligger mindre enn fire poeng fra hverandre, står sporet uavklart. Åpne rullvelgeren for å se forslagene i rangert rekkefølge. Bruk **Bytt rull** hvis en automatisk tildeling valgte feil rull.

Under en utskrift kan appen erstatte en eldre tildeling når materialet eller fargen avviker tydelig fra lagerrullen og både plateprofilen og det aktive AMS-sporet peker på én kandidat. Når skriveren er ledig, kan appen også bruke en tidligere plate på samme skriver hvis profil, materiale og palettfarge stemmer. Ved treff på en navngitt produktserie eller Silk kan en rull med registrert forbruk gå foran en ubrukt rull med samme produkt og farge. Hvis AMS-avlesningen avviker fra lagertildelingen, viser skriverkortet det observerte materialet og et eventuelt AMS-estimat. Den lagrede tildelingen vises separat. Åpne rullvelgeren for å identifisere rullen.

### Se hvilken plate og rull som ble brukt

Under utskrift viser Bambu Live jobbnavnet, G-kodefilen skriveren oppgir, platen og lagene når disse er tilgjengelige. Filnavnet kan fortsatt inneholde «PETG» etter at du har byttet materiale i Bambu Studio. Når skriveren deler den slicede 3MF-filen over lokal FTPS, gir filen planlagt gramforbruk og filamentprofiler per plate. Det aktive AMS-sporet viser hvilken fysisk rull som mater skriveren.

Har filen en generell eller ukjent filamentprofil, kan en mer presis profil fra det aktive AMS-sporet hjelpe appen å identifisere rullen. Hvis begge kildene bare oppgir Generic PLA og to ulike ruller har samme gråfarge, velger du den innsatte rullen i rullvelgeren for sporet.

For en fil med flere plater har skriverens platenummer forrang. Hvis skriveren bare oppgir totalt antall lag, kan appen velge platen når nøyaktig én har det lagantallet. Så lenge flere plater passer, står plate og planlagt gramforbruk som ukjent.

Enkelte skrivere oppgir et internt filnavn som `plate_1.gcode`. Filament Manager leter da etter filen med samme navn som jobben og sjekker platenummer og antall lag. Hvis senere meldinger mangler filnavn eller plate, kan modellbildet og prosjektvisningen bruke bekreftede opplysninger fra samme pågående utskrift.

Under oppvarming kan skriveren fortsatt vise den forrige rullen. Bytter den for eksempel fra A2 til A3 før første lag og bruker den registrerte rullen i A3 gjennom hele utskriften, føres plateforbruket på A3 alene. En rull som blir stående i materen når utskriften begynner, kan telle selv om skriveren melder første lag og aktivt spor i separate meldinger.

Når utskriften fullføres, registreres hele den planlagte vekten for platen. Hvis filen er utilgjengelig eller flere plater fortsatt passer, står gramestimatet som ukjent. Ved bekreftet avbrudd eller feil bruker appen siste fremdrift meldt innen tre minutter før stopp. For eksempel gir 50 % av en plate på 11,39 g et estimat på 5,695 g. Et bekreftet avbrudd ved 0 % kan gi 0 g. Mangler platen eller en gyldig fremdriftsmelding ved avbrudd, står forbruket som ukjent. Et registrert forbruk beholdes ved ny tilkobling eller omstart av appen. En bekreftet ny utskrift av samme fil teller som en egen jobb.

For en fullført plate med flere filamenter oppgir filen hver andel, og skriveren kobler filamentene til AMS-sporene. Appen trekker de andelene den kan knytte til rullene som matet utskriften. En uavklart andel inngår fortsatt i jobbsummen.

Ved avbrudd bruker appen den meldte fremdriften til å anslå forbruket. Har appen fulgt utskriften siden oppstart og sett at bare én kjent rull har matet, føres estimatet på den rullen, opptil rullens planlagte andel av hele platen. Eksempelvis gir 55 % av 8,83 g et estimat på 4,857 g. Hvis bare A2 har matet og filen planla 5,34 g fra A2, føres 4,857 g på A2 og 0 g på A3.

Hvis flere farger peker på samme AMS-spor, legger FM sammen de planlagte mengdene for det sporet. Har én bekreftet rull stått for hele utskriften fram til avbruddet, beregnes kostnaden fra forbruksestimatet og rullens innkjøpspris. Har AMS allerede redusert restvekten på den rullen under jobben, beholdes både restvekten og avrundingsresten. Uten et slikt trekk gjelder vanlig lagerføring.

Når alle planlagte spor har matet, fordeler appen det anslåtte forbruket i forhold til den planlagte vekten for hvert filament. Et avbrudd ved 10 % av en plate på 50,11 g gir for eksempel et jobbestimat på 5,011 g. Hvis begge rullene starter uten avrundingsrest og AMS ikke korrigerer vekten underveis, blir fordelingen slik.

| Rull | Planlagt for platen | Anslått ved 10 % | Lagertrekk | Rest til neste utskrift |
| --- | ---: | ---: | ---: | ---: |
| A2 | 22,48 g | 2,248 g | 2 g | +0,248 g |
| A3 | 27,63 g | 2,763 g | 3 g | −0,237 g |

Neste gang rullen brukes, regner appen med 0,248 g ekstra for A2 eller 0,237 g mindre for A3 før den avrunder lagertrekket. Hvis appen kobler seg til midt i en flerfargeutskrift og bare ser ett spor mate, står jobbens anslåtte forbruk ufordelt.

### Registrer en RFID-rull etter utskrift

Bambu Live lagrer RFID-en på utskriften når skriveren bekrefter at rullen mater filament. Hvis rullen mangler i lageret, kan du registrere den senere eller knytte RFID-en til en eksisterende rull. Ved ett sikkert treff kobler appen automatisk rullens andel av det registrerte forbruket til riktig utskrift. Prosjektet viser materialkostnaden når alle andelene har innkjøpspris, valuta og opprinnelig vekt.

Koblingen endrer verken restvekten eller utskriftens totalforbruk. Hvis AMS viser 830 g igjen etter en utskrift på 2,51 g, beholder du 830 g når du godtar AMS-estimatet. De 2,51 grammene telles én gang i historikken.

Mangler RFID på selve utskriften, kan FM likevel finne rullen når du registrerer den. Skriveren må ha brukt sporet, og samme RFID-brikke og rull-ID må være lest i det sporet på samme skriver innen seks timer før start og seks timer etter avslutning. Du kan registrere rullen senere. Hvis sporet ble tømt, skriveren mistet forbindelsen, avlesningene spriker eller flere ruller passer, lar FM forbruket stå ufordelt.

Når Bambu Live starter, eller du registrerer en RFID-rull, sjekker FM også eldre utskrifter som har registrert forbruk uten en tilknyttet rull. Alle førte vekttrekk og korrigeringer må gjelde samme utskrift, spor og RFID, og summen etter korrigering må stemme nøyaktig med utskriftens forbruk. Hvis én rull passer, viser FM kostnaden ut fra den registrerte innkjøpsprisen. Restvekten og det opprinnelige forbruket forblir uendret.

### Etterregistrer forbruk for en fullført utskrift

Åpne utskriften i **Prosjekter** på skrivebordet. Når en fullført jobb er koblet til et brett, sjekker appen om den mangler forbruk. **Planlagt forbruk** gjelder brettet før utskrift. **Anslått forbruk** er estimatet som er registrert på jobben.

- **Automatisk.** Hvis dette er den siste jobben på skriveren, kan appen sammenligne G-koden som ble lagt til i prosjektet før utskriftsstart, med en ny kopi fra skriveren. Filene må være identiske. Appen kontrollerer også brett, lag og hvilke ruller som matet skriveren. Skriveren må være på nett med godkjent Bambu Live-tilkobling og medietilgang.
- **Oppdater forbruk.** Når det trengs en vurdering, velger du forbrukskortet i prosjektet. Velg riktig jobb hvis flere mangler forbruk. Sjekk kilden, brettet, antall lag og gram per filament før du velger **Bekreft forbruk**.
- **G-kodefil.** Hvis appen mangler en sikker kilde eller finner motstridende filer, velger du den opprinnelige `.gcode.3mf`-filen. En ny eksport kan ha andre estimater. Ved delt bibliotek kontrollerer den sammenkoblede verten filen. Hvis verten ikke bekrefter lagringen, velger du **Oppdater** og sjekker resultatet før du prøver igjen.

For en jobb uten prosjektkobling åpner du **Prosjekter → Kalender** og velger **Vis også nylige skriverjobber uten å legge dem til i Prosjekter**. Velg datoen og **Oppdater forbruk** på den aktuelle jobben.

Etterregistrering fyller ut den eksisterende jobben med rullene fra utskriften. **Restvekten på rullene forblir uendret**, også hvis du har flyttet dem eller justert vekten manuelt. Appen erstatter ikke et allerede registrert forbruk.

Hvis du har registrert samme rull flere ganger i ett spor, kan appen føre forbruket på den ene registreringen som er igjen. Skriverloggen må bekrefte samme fysiske RFID-brikke for hver registrering. Utskriften vises ikke i listen hvis opplysningene mangler eller spriker, eller hvis flere registreringer fortsatt har samme brikke.

### Kontroller restvekten

For en prøverull i AMS 3P eller 3H bruker appen en fersk avlesning i gram og den oppgitte rullkapasiteten. For eksempel tilsvarer 247 g av 250 g 98,8 %, selv når skriveren rapporterer 24 %. Hvis AMS bare oppgir prosent for prøverullen, lar appen estimatet stå tomt.

En AMS som rapporterer gram direkte, kan vise litt mer enn lageret. Når en RFID-merket rull har matet skriveren, kan et fall fra 340 g til 333 g redusere en lagervekt på 330 g til 323 g. Gjentatte målinger og svingninger opp igjen gir ingen ekstra trekk. Når jobben avsluttes, tar appen hensyn til det som allerede er trukket fra hver rull.

Plausible AMS-avlesninger kan korrigere restvekten på en rull uavhengig av jobbhistorikken. Når utskriften avsluttes, registrerer appen plateforbruket én gang og trekker den delen som gjenstår på hver identifisert rull. En plate på 7,68 g gir dermed 7,68 g på jobben. Hvis rullen starter uten avrundingsrest og en AMS-korreksjon allerede har trukket 5 g under utskriften, gjenstår 3 g å trekke fra lageret.

Lageret viser hele gram. Appen tar med avrundingsresten videre på den samme fysiske rullen. Uten AMS-korreksjoner vil ti utskrifter på 0,40 g fra samme rull redusere restvekten med til sammen 4 g. Hver jobb beholder sitt eget estimat på 0,40 g. Statistikken summerer filestimatene før totalsummen avrundes til hele gram.

Har du skrevet ut mens Filament Manager var avslått, kan neste AMS-estimat avvike fra lageret. Appen venter på bekreftelse av et stort avvik på samme RFID-rull. En fullført ny avlesning, bruk i en senere utskrift eller tre samsvarende rapporter med minst fem minutter mellom hver kan bekrefte endringen. På en kilosrull kan avlesningene variere med opptil 20 g. Dette korrigerer restvekten i lageret. En utskrift som foregikk i sin helhet mens appen var frakoblet, kan ikke rekonstrueres fra vektforskjellen. Vil du bruke et ferskt estimat selv, åpner du **Oppdater vekt → Bruk AMS-estimat** på den RFID-identifiserte rullen.

#### Hvorfor forbruk og lagertrekk kan være ulike

**Anslått forbruk** hentes fra utskriftsfilen. På lageret teller også vektendringer som appen har godkjent fra AMS underveis. Appen gjør opp hver rull for seg. Et ekstra gram trukket fra én rull kan derfor ikke dekke forbruket på en annen.

| Materiale | AMS-spor | Anslått forbruk | Trukket underveis | Trukket ved avslutning |
| --- | ---: | ---: | ---: | ---: |
| Hvit PLA | 1 | 10,02 g | 10 g | 0 g |
| Svart PLA | 5 | 4,24 g | 4 g | 0 g |
| Rød PLA | 2 | 3,37 g | 2 g | 1 g |
| Oransje PLA | 3 | 0,67 g | 2 g | 0 g |
| Hvit Support for PLA | 4 | 0,72 g | 1 g | 0 g |
| **Totalt** | | **19,02 g** | **19 g** | **1 g** |

Her gikk støtterullen fra 231 til 230 g under utskriften. Det dekket hele andelen på 0,72 g. AMS meldte at den oransje rullen gikk ned 1 g to ganger. Bare den røde rullen trengte et ekstra trekk da jobben var ferdig.

**Lageret gikk ned 20 g. Prosjektet viser 19,02 g.** Du trenger ikke justere vekten for å få tallene til å stemme overens. Er du usikker på hvor mye som er igjen på rullen, kan du [kontrollere restvekten](#kontroller-restvekten). Hvis en fullført jobb mangler forbruk, kan du [sjekke den koblede utskriften](#etterregistrer-forbruk-for-en-fullført-utskrift).

### Når en rull går tom

Ved automatisk rullbytte kan AMS anslå at den oppbrukte rullen fortsatt har for eksempel 10 g igjen. Når Bambu Live mottar printerens melding om automatisk bytte fra et kjent spor, beholder rullen plassen sin med sist registrerte vekt. Hvis meldingen uteblir, kan appen også kjenne igjen byttet når sporet går tomt og en RFID-identifisert rull av samme katalogvariant overtar innen tre minutter i samme utskrift. Plasseringen bevares etter omstart.

Når du tømmer materialprofilen for en rull uten RFID i Bambu Studio mens skriveren er ledig, går rullen tilbake på lager med samme restvekt så snart AMS bekrefter den tomme profilen. Dette gjelder også en rull du selv valgte fra kandidatlisten. Du kan tildele en ny rull selv om filament fortsatt står fysisk i sporet.

Hvis en delmelding utelater rullens identitet eller materiale mens siste AMS-maske fortsatt viser filament der, beholder appen tildelingen til den får tydeligere informasjon. En tildelt rull på 0 g beholder også plassen sin når AMS bekrefter tomt spor, selv om selve byttet ikke ble observert.

Rullen vises under lav beholdning når vekten er innenfor den valgte grensen. Når du tar ut rullen, kan du frigjøre sporet under **Printere** eller velge **Marker som oppbrukt (tom)** i Lager. Leser AMS en annen RFID i sporet først, overtar den nye rullen plassen hvis den er registrert. En ukjent RFID frigjør den gamle tildelingen.

### Lagre MQTT-diagnostikk

«Start innsamling» under MQTT-diagnostikk samler statusbildene som når appen. CSV-eksporten kan mangle kortvarige felt, mellomverdier og gjentakelser mellom to oppdateringer. På en paret klient inneholder statusbildet bare opplysningene som verten deler. Et felt som mangler i eksporten, kan ha vært sendt av skriveren. Et statusbilde kan også inneholde felt fra tidligere meldinger. Velg **Eksporter CSV** før du går ut av Innstillinger eller lukker appen for å ta vare på opptaket.

## Prosjekter og produksjonskostnad

[![Prosjektbibliotek med etiketter, sist brukte prosjekter og en pågående utskrift på Borealis](images/v0.60.0/nb/projects.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/projects.png)

Åpne **Bibliotek** for å søke og filtrere. Velg **Importer 3MF** for en ny modell eller **AMS-studio** for å lage en fargeplan. Knappen med skyvebryterne ved siden av importknappen åpner **Prosjektinnstillinger**. Her finner du automatisk lagring av 3MF, utskriftshistorikk, etiketter og papirkurv.

Når du åpner et prosjekt, finner du filoppdateringene øverst. **…** åpner **Administrer prosjekt** med filkopier, arkivering og papirkurv. Endringene lagres automatisk i det aktive biblioteket. Hvis klienten mister forbindelsen før verten bekrefter lagringen, sjekker du prosjektet på nytt før du gjentar handlingen.

Lagre 3MF-filen i Bambu Studio etter at du har flyttet eller fjernet deler. Importer den i **Prosjekter** og legg til G-koden for å få anslag per brett.

**Utskriftsprofil** under prosjektnavnet viser modellen og dysen fra filen. Under **Skriver for neste utskrift** foreslår appen en skriver hvis bare én passer til modellen. Har du flere som passer, velger du selv. Valget lagres for denne produksjonen. Velger du en annen modell, skjules de gamle tids- og gramanslagene for kommende brett. Velg riktig modell i Bambu Studio, lag ny G-kode og velg **Oppdater G-kode**. Når appen kan bekrefte at brett og materialer er de samme, oppdaterer den anslagene og beholder utskriftshistorikken. Hvis appen ikke kjenner igjen et eldre prosjekt, bruk **Oppdater 3MF** med den opprinnelige prosjektfilen først.

Under en gjenkjent utskrift viser **Skriver ut på** hvilken skriver som jobber. Når produksjonen er ferdig, viser **Skrevet ut på** hvilke skrivere som faktisk ble brukt. Du kan planlegge neste produksjon på en annen skriver uten å endre historikken.

I **Oversikt** og **Prosjekter** viser **Skriver ut brett 1** hvilket brett som er i gang. Prosenttallet ved skriveren gjelder dette brettet. I et prosjekt med tre brett står **Fullført** på 0/3 til den første utskriften er registrert.

### Color Studio

Velg **Prosjekter → Bibliotek → Color Studio → Åpne 3MF**. Du kan prøve en redigerbar `.3mf` du har lastet ned for Bambu Studio, før du registrerer den som prosjekt. En G-kodeeksport alene er ikke nok til å bytte farger. Har du lagret en modell i et prosjekt, kan du åpne **Color Studio** derfra.

1. Dra for å rotere, hold Skift og dra for å flytte modellen, eller rull for å zoome. Klikk på prosenttallet for å tilbakestille visningen. **Printstruktur** gir et inntrykk av overflaten og glansen.
2. Klikk på en farge på modellen og velg en fargeprøve. Byttet gjelder alle brett som bruker filamentet. Velg **Lås farge** for å beholde den når du prøver **Inspirer meg** eller **Roter fargene**.
3. Gi varianten et navn og velg **Lagre**. Du finner **Lagrede varianter** igjen for samme fil i samme bibliotek på denne enheten. Det er plass til 24 per fil. Velg **Sammenlign** for å se originalen eller en lagret variant til venstre. Begge visningene beveger seg sammen.

Velg **Hent estimater fra G-kode** og åpne en tilhørende `.gcode.3mf` med alle brettene skivet. Color Studio bruker anslagene for originalfargene bare i forhåndsvisningen. **Bare farger med nok på én rull** sjekker hver rull etter reservasjoner i AMS-planene. Bruker du samme materiale og farge flere steder på valgt brett, legges grammene sammen.

**Lagre 3MF i Nedlastinger** beholder filnavnet med `CS-`-koden. Ligger en identisk kopi der fra før, bruker FM den igjen. Hvis en annen fil har samme navn, lagrer FM kopien i en ny undermappe som starter med `FM-Color-Studio-`. Den eksisterende fila blir liggende urørt. Miniatyrbildene i fila kan fortsatt vise originalfargene. **Planlegg prosjekt** registrerer varianten i Prosjekter med en lagret kopi. Du kan også hente den der under **… → Last ned lagret 3MF**.

**Korteste vei til utskrift.** Åpne kopien i Bambu Studio og behold filnavnet med `CS-`-koden. Velg den planlagte skriveren, skiv brettet og sjekk hvilken AMS-plass hver farge skal bruke før du sender jobben. La Filament Manager følge utskriften med Bambu Live. Ved [sikkert treff](#koble-en-fullført-utskrift-til-et-prosjekt) henter appen anslagene fra skriveren og teller den ferdige kopien. Da kan du hoppe over **Oppdater 3MF** og **Hent estimater fra G-kode**.

**Hvis du endrer modellen eller trenger anslag på forhånd**, lagrer du den redigerbare 3MF-fila i Bambu Studio og skiver alle brettene på nytt. For å [beholde prosjekthistorikken](#ta-vare-på-modellen-og-oppdater-estimatene) velger du **Oppdater 3MF** i samme prosjekt. La valget om å lagre en kopi stå på og bekreft med **Oppdater prosjekt**. Legg til den nye `.gcode.3mf`-fila der med **Hent estimater fra G-kode** eller **Oppdater G-kode**.

### Sjekk filament før utskrift

Åpne **Kommende behov** for den valgte skriveren. Hvert brett viser hva som trengs til neste kopi. Totalen gjelder alle gjenstående kopier og utelater utskriften som allerede er i gang.

| Status | Hva du kan gjøre |
| --- | --- |
| **Klar til utskrift** | Riktige ruller står i skriveren og har nok filament. Du kan starte utskriften i Bambu Studio. |
| **Ruller å sette inn** | Sjekk rullnummer og plassering. Sett den foreslåtte rullen i valgt skriver før du starter. |
| **Venter til utskriften er ferdig** | Rullene i skriveren dekker de planlagte kopiene. Vent til jobben er ferdig. |
| **Må sjekkes** | Sjekk skriver, tildelte ruller og restvekt. Ved **Mangler estimat fra skiving** kan du [legge til riktig eksport](#ta-vare-på-modellen-og-oppdater-estimatene). |
| **Venter på filament** | Se hvilket materiale som mangler og hvor mange gram som er tilgjengelige etter reservasjoner. Sjekk rullen og profilen før du kjøper mer. |

Hvis **Oversikt** viser **Sjekk kommende brett**, går du gjennom **Kommende behov** og **Foreslått rekkefølge** før neste brett. Utskriften som pågår, kan fortsette.

**Support for PLA.** Planleggeren kjenner igjen `PLA-S` og Bambu-profilen `GFS02` som **Support for PLA**. Den beregner behovet for vanlig PLA, **Support for PLA** og **Support for PLA/PETG** hver for seg selv om alle tre er hvite.

Filament 5 i fila kan komme fra AMS-spor 4. Hvis appen likevel melder at det mangler filament, [sjekk hvilken rull som er koblet til sporet](#sett-inn-eller-identifiser-en-rull) og oppdater **Kommende behov**.

**TPU i prosjekter.** Filament Manager kjenner igjen `TPU-AMS` i filen som **TPU for AMS**. Vanlig TPU og TPU på 2,85 mm har hver sin beholdning, selv om alle tre har samme farge. På P3C og H3C velger du sporet der rullen står i det integrerte AMS-et, også når du bruker bypass. På P1S bruker du **EXT** for vanlig TPU og kan bruke AMS for **TPU for AMS**.

Uten RFID viser en profil som **Generic TPU** hva sporet er satt opp for. Hvis brettet må sjekkes, se etter at riktig rull er tildelt sporet, og at skriveren rapporterer samme materiale og farge som prosjektet. Bare bekreftede RFID-treff får merket **RFID**.

### Koble en fullført utskrift til et prosjekt

**Koble sikre utskriftstreff automatisk** er på som standard. Du kan slå det av under **Prosjektinnstillinger** på verten eller den frittstående maskinen. Dette valget er uavhengig av historikken for uplanlagte utskrifter.

La Filament Manager kjøre på verten mens du skriver ut. Når appen har fulgt en vellykket jobb, kan den telle én manglende kopi på et planlagt brett. Navn, brettnummer og anslått filamentforbruk fra G-koden må peke på ett prosjekt. Hvis appen har registrert fargene som ble brukt, må også de stemme.

**Flere utskrifter av samme modell.** Har du slått på automatisk utskriftshistorikk, kan du åpne en samlet modell i **Bibliotek** og se hver produksjon. Tallet 3/3 kan for eksempel bety én kopi i hver av tre produksjoner. FM teller hver skriverjobb én gang. Hvis en utskrift mangler rullpris, kan FM vise et estimat fra en entydig gruppepris. Den delen av kostnaden vises på egen linje.

Starter du en ny produksjon fra en slik historikkoppføring, kan FM også telle en kopi med ny farge eller endret skiving. Begge utskriftene må kunne bekreftes i skriverens lokale arkiv. FM sammenligner MakerWorld-modell, brett og objekter. Mangler modell-ID, kan et entydig samsvar mellom brettbilde, filnavn og objekter brukes. Jobben må tilhøre én åpen produksjon på riktig skriver. Hver jobb beholder sitt eget forbruk, og koblingen trekker ingenting fra rullene. Velg **Angre** for å fjerne en automatisk kobling.

For en lagret Color Studio-variant uten egne anslag må appen kunne lese G-koden fra skriveren. Den sjekker blant annet filnavn, brett, antall deler, materialer, farger og AMS-plasser mot prosjektet. Den kontrollerer også at skriverloggen bekrefter samme jobb og G-kode. Mangler det opplysninger, må du vurdere treffet selv. Anslag for tid, lag når tilgjengelig og gram per farge følger koblingen i denne produksjonen. **Angre** fjerner koblingen og anslagene for den utskriften. Forbruket i skriverloggen og den lagrede 3MF-fila er uendret.

**Avbrutt Color Studio-utskrift.** Med automatisk utskriftshistorikk og automatisk kobling slått på kan FM registrere et mislykket forsøk på et planlagt brett selv om alle fargene var sendt til samme spor. FM må ha fulgt jobben fra start og bekreftet prosjektet, G-koden og rullen som matet. FM kan fortsatt registrere forsøket etter en kort pause før avbruddet hvis det er mulig å bekrefte at det er samme jobb. Forsøket inngår i forbruk og kostnad. Antall fullførte kopier og fargeplanen er uendret.

Mens utskriften pågår, bruker **Kommende behov** det bekreftede anslaget fra skriveren for flere kopier av samme brett. Skiver du brettet på nytt med én ekstra rull **Support for PLA** eller **Support for PLA/PETG**, kan appen gjenkjenne den når både profilen og AMS-sporet stemmer. Du ser støttematerialet på en egen linje, selv om modellfilamentet har samme farge. Manglende filament eller usikre treff gir fortsatt varsel.

- **Koblet automatisk** vises i **Bretthistorikk** og øverst i prosjektet for den nyeste utskriften det siste døgnet. Velg **… → Angre kobling** ved utskriften hvis jobben ble koblet til feil prosjekt. Utskriftshistorikken og rullvektene er uendret. Den kan vurderes manuelt igjen.
- Når du skiver på nytt med samme filnavn, kan skriveren vise forrige G-kode under oppvarming. Etter en vellykket utskrift kan FM etterregistrere forbruket automatisk hvis arkivet fra utskriften, brettet, AMS-sporene og RFID på alle rullene stemmer. FM beregner kostnaden fra registrerte rullpriser. Etterregistreringen endrer ingen rullvekter.
- Hvis to ulike filer er observert under selve utskriften, eller rullene er usikre, blir ikke konflikten løst automatisk. Etter en vellykket utskrift kan du velge **Fullført** på brettet for å telle kopien manuelt. Sjekk registrerte AMS-endringer før du eventuelt justerer rullene.
- Hvis utskriften hører til prosjektet, men resultatet ikke kan brukes, åpner du **…** ved utskriften og velger årsak under **Feilprint**. Forbruk og kostnad blir stående, og brettet mangler igjen én kopi.
- Eldre jobber, usikre treff og ekstra kopier krever manuell vurdering. Sjekk tidspunktet før du kobler jobben til brettet. Forslagene bygger på de siste 150 avsluttede jobbene med brukbare data fra den valgte skriveren.

Hvis du kaller brett 1 *Lokk* i `Eske.3mf`, kjenner appen igjen både `Eske_Lokk` og `Eske_plate_1`. Lagre brettnavnet i Bambu Studio før du importerer filen. Bambu Live kan vise jobben som pågår, før du har bekreftet koblingen til brettet.

Har du flere versjoner med samme navn, bruker appen også anslag fra G-koden du har lagt til. Den foreslår bare ett prosjekt i livevisningen når de andre kan utelukkes. Når du henter et prosjekt ut av arkivet, kan du få forslag fra siste døgn selv om en tidligere utskrift med samme navn ligger i den automatiske historikken.

**Ulike filamentanslag** betyr at navn og brett stemmer, men at prosjektet og utskriftsfilen anslår ulikt forbruk. Dette kan skje hvis du legger flere kopier på brettet. Åpne listen for å se avvik eldre enn ett døgn.

Velg **Vurder utskrift** og sjekk antall deler før du kobler jobben til prosjektet. **Ignorer** skjuler varselet for denne jobben i prosjektet. Du kan velge **Angre** med en gang. Utskriftsloggen er uendret.

- **Koble til som fullført** bekrefter en utskrift. Har du allerede registrert den manuelt, erstatter koblingen én manuell registrering. Velg **Registrer én til** hvis det er et nytt eksemplar.
- **Knytt til mislykket utskrift** tar med forsøket i historikken og regnskapet. Brettets status og antall ferdige eksemplarer forblir uendret.
- Åpne **Bretthistorikk** på brettet for å angre siste endring. Prosjekthistorikken følger biblioteket. Koblingen trekker ikke filament fra lageret på nytt.

Åpne **Produksjon** for å sammenligne planlagt tid og forbruk for de vellykkede eksemplarene med alle registrerte forsøk. To utskrifter av brett 1 gir fortsatt bare ett komplett sett hvis du har skrevet ut brett 2 én gang og trenger ett av hvert. Forløpt tid regnes fra registrert start til slutt og kan inkludere pauser. Tid fra flere jobber legges sammen.

Materialkostnaden bygger på rullenes innkjøpspris, startvekt og registrert forbruk. Mangler en pris, kan du legge den inn på rullen senere. Ved neste oppdatering viser FM den manglende kostnaden for både manuelt og automatisk koblede utskrifter, også mislykkede forsøk. Hele forbruket må være fordelt på ruller med pris, valuta og startvekt. Du trenger ikke koble utskriften på nytt. Rullvekter og kostnader som allerede er lagret i prosjektet, forblir uendret.

≈ markerer anslag. En brøk som 2/3 betyr at to av tre forsøk har data for feltet. Kostnad per ferdig sett krever prisdekning for alle forsøk og deler samlet materialkostnad, inkludert mislykkede forsøk og ekstra eksemplarer, på antall komplette sett. Hver valuta vises separat. **Anslått pris per kg** brukes til å planlegge gjenstående utskrifter.

### Når utskriften er ferdig, men delen er feil

Etter en utskrift kan **Vurder utskrift** vises når appen finner én passende fullført jobb. Sjekk brettnummer og sluttid. Fargeprøvene for forbruk kommer fra rullene som er registrert på jobben, og vises bare når fargen er kjent.

Hvis skoene på brett 3 ble røde i stedet for svarte, velger du **… → Feil farge** på den røde jobben. Bruk **Annen feil** for andre mangler. I **Bretthistorikk** kan du også merke en allerede registrert kopi eller omgjøre valget med **… → Tell som fullført**. Merkingen gjelder bare prosjektet. Skriveren kan ha fullført begge jobbene, mens bare det svarte paret teller mot målet når du kobler det til. Tid, forbruk og materialkostnad for begge forsøkene blir med i rapporten når dataene finnes.

**Svinn** i prosjektlisten følger søket og filtrene dine. Velg **Arkivert** for å se tidligere produksjonsrunder. Du kan fordele svinnet på feilårsak, skriver eller prosjekt og se hvilke brett det gjelder inne i en produksjonsrunde.

Svinn omfatter mislykkede skriverjobber og kopier du har merket som feilprint. Et godkjent omtrykk inngår bare i produksjonstotalen. Søylene viser andelen av feiljobbene. En verdi med (2/3) bygger på data fra to av tre jobber. En strek betyr at verdien er ukjent.

### Lag flere av samme modell

Velg **Ny produksjon** i prosjektet. Sjekk skriveren og anslagene i forhåndsvisningen. Velg **Avbryt** for å gå tilbake uten endringer, eller bekreft med **Ny produksjon** for å arkivere forrige runde. Appen beholder modellen, produksjonsmålet, rekkefølgen og tidsinnstillingene. Den nye runden begynner med null ferdige brett. Tidligere koblede jobber foreslås ikke igjen. Du starter selve utskriften i Bambu Studio.

Vil du skrive ut på nytt på en annen skriver, velger du skriveren i forhåndsvisningen og bekrefter med **Ny produksjon**. Velg den nye skriveren i Bambu Studio og lag ny G-kode. Har du også endret plasseringen eller antallet deler, bruker du **Oppdater 3MF** før du legger til den nye G-koden. Behold de samme brettnumrene slik at hver utskrift fortsatt er koblet til riktig brett.

Du kan også starte med **Oppdater 3MF** på et fullført prosjekt. Hvis den nye fila krever en egen runde, velger du **Ny produksjon** i forhåndsvisningen. Bekreft skriveren og runden. Fila ligger klar til du velger **Oppdater prosjekt**. Legg deretter til G-koden.

Hvis brettoppsettet er det samme, kan du åpne den nye `.gcode.3mf`-fila direkte. Når FM gjenkjenner en annen skrivermodell og produksjonsmålet er nådd, får du se den nye skriveren og estimatene. Velg **Ny produksjon** for å lagre dem sammen.

Under **Arkivert** får hver avsluttet runde sitt eget modellkort. Åpne kortet for å se historikk, lagret utskriftsprofil, anslag og materialkostnader. Bruk knappen med nummeret til den nyeste runden for å gå tilbake til produksjonsplanen. **Flytt til arkiv** skjuler hele modellen fra den vanlige oversikten uten å starte en ny runde.

### Ta vare på modellen og oppdater estimatene

Lagre endringene i Bambu Studio. Åpne prosjektet og velg **Oppdater 3MF**. Sjekk utskriftsprofilen og antallet deler før du bekrefter. Hvis alle forsøkene i runden mislyktes, kan du endre oppsettet og prøve igjen i samme runde. Forsøkene beholder sitt registrerte forbruk. Har du allerede fullført deler av produksjonen, velger du **Ny produksjon** før du endrer oppsettet.

Velg **Hent estimater fra G-kode** og åpne den tilhørende `.gcode.3mf`-fila fra Bambu Studio. En ren `.gcode`-fil mangler prosjektarkivet som trengs her. Et hakemerke og **Oppdater G-kode** viser at estimatene er koblet til. Gramforbruket gjelder hele brettet med alle kopiene. Eksporter på nytt hvis du endrer oppsettet.

Hvis verten ikke har bekreftet lagringen, velger du **Oppdater**. Vent til biblioteket er oppdatert, og åpne prosjektet igjen. Velg samme `.gcode.3mf` på nytt bare hvis estimatene fortsatt mangler og brettoppsettet er uendret. Appen beholder den lagrede 3MF-kopien av modellen når du legger til estimater.

I et delt bibliotek sendes G-kodeeksporten til den sammenkoblede verten for kontroll når du legger den til. Appen lagrer filens kontrollsum og brettdata for senere kontroll av forbruk. Valget om å beholde en egen 3MF-kopi gjelder separat.

**Lagre en kopi av 3MF-fila automatisk ved import** er på som standard. Valget ligger i **Prosjektinnstillinger** og gjelder framtidige importer på denne enheten i det valgte biblioteket. Når du oppdaterer en modell, velger du i forhåndsvisningen om kopien skal erstattes.

For et eksisterende prosjekt kan du velge **… → Lagre 3MF-kopi** og finne den samme filen. Velg **… → Last ned lagret 3MF** for å hente en ny kopi til Nedlastinger. I et delt bibliotek ligger kopien på verten. Den følger med i full sikkerhetskopi fra og med format v2.

### Samle utskrifter uten å planlegge

Slå på **Opprett prosjekter automatisk når uplanlagte utskrifter starter** i **Prosjekter → Bibliotek → Prosjektinnstillinger** på verten eller den frittstående maskinen.

Når Bambu Live identifiserer en ny utskrift på en godkjent skriver, vises den under **Pågår**. FM beholder eksisterende planer og lager et eget kort for hvert uplanlagte forsøk. Du kan åpne kortet for å følge fremdriften. En pause eller et brudd i forbindelsen lar kortet stå under **Pågår**.

Når skriveren bekrefter resultatet, flyttes samme kort til **Fullført** eller **Feilet**. Avbrutte forsøk teller ikke som ferdige kopier. FM følger opp kortet også etter omstart og hvis du slår av automatisk oppretting underveis. Prosjektet bruker tall fra skriverloggen uten å trekke filament på nytt.

Når medier fra skriveren er aktivert, viser FM brettbildet så snart det er tilgjengelig under **Pågår**. FM ser etter en original 3MF-fil i **Nedlastinger** og ett nivå med undermapper på verten eller den frittstående maskinen. Hvis både modell-ID og profil-ID fra MakerWorld stemmer og bildet er entydig, får prosjektkortet originalens forsidebilde. Ellers bruker FM brettbildet. Åpne kortet under utskrift for å se brettet med fargene du valgte.

Oppslaget skjer lokalt. FM lagrer bildene i prosjektbiblioteket, der de også blir synlige for tilkoblede klienter. Originalfila blir liggende urørt. Et albumfoto du selv har valgt som forside, har førsteprioritet.

FM sjekker også de siste 150 avsluttede jobbene per godkjent skriver og henter inn vellykkede uplanlagte utskrifter du gikk glipp av. Åpne en utskrift for å legge til bilder eller velge **Ny produksjon**. Skriverloggen kan ikke gjenopprette en redigerbar 3MF-fil.

Under **Utskrifter med samme navn** kan du åpne en gruppe og velge hver enkelt jobb. Appen grupperer utskrifter med samme beskrivende navn, skriver og brettnummer. En gruppe kan inneholde ulike versjoner av modellen. Tid og gram vises for gruppen når alle jobbene har tall for dem.

Når du gir en skriver nytt navn i Filament Manager, vises både gamle og nye utskrifter under det nye navnet. Skriver-ID-en holder utskrifter fra ulike skrivere med samme navn adskilt. For eldre utskrifter uten skriver-ID slår appen opp den enkelte jobben i bibliotekets utskriftslogg. Hvis jobben mangler der, beholdes det lagrede navnet.

Hvis navnet bare inneholder skiveinnstillinger, bruker appen filament eller skrivernavn sammen med sluttidspunktet. Du kan fortsatt søke på det opprinnelige navnet. Bruk blyanten for å gi én utskrift et eget navn. Kjente automatiske kalibreringsjobber vises ikke som prosjekter.

Når du slår av innsamlingen, beholder du prosjektene som allerede er lagt til.

### Arkiv og papirkurv

- Velg **… → Flytt til arkiv** for å ta vare på prosjektet og stoppe oppfølgingen. Du finner det igjen under **Arkivert**.
- Velg **… → Flytt til papirkurven** og bekreft for å fjerne et prosjekt fra oversikten. Alle produksjonsrundene, bildene og en eventuell 3MF-kopi følger med. Trykk **Angre** for å hente det tilbake med én gang.
- Senere kan du åpne **Prosjekter → Bibliotek → Prosjektinnstillinger → Papirkurv** og velge **Gjenopprett**. Her finner du også fjernede AMS-prosjekter. Hvis et nytt AMS-prosjekt bruker samme navn, gi det et annet navn først.
- **Slett permanent** krever en ekstra bekreftelse. Papirkurven tømmes aldri automatisk. Endringene gjelder alle som bruker biblioteket. Skriverloggen, eksterne originalfiler og tidligere sikkerhetskopier blir liggende.

### Inspirasjon og kalender

Åpne **Prosjekter → Inspirasjon** for å finne igjen noe du har skrevet ut. Du kan se egne bilder, farger og notater. Forslagene varierer fra dag til dag og tar hensyn til favoritter og utskrifter fra samme måned i tidligere år. **Vis et annet** blar videre. I et nytt bibliotek kan du se planlagte modeller fram til du har godkjente utskrifter.

I **Prosjekter → Kalender** viser tallene antall utskrifter på hver dato. Velg en dag for å se godkjente utskrifter, feilprint og mislykkede forsøk. Åpne en registrert jobb for å gå til riktig produksjonsrunde. Bruk piltastene til å gå mellom dagene, eller velg en måned i nedtrekkslisten. Tidspunktene vises i lokal tid.

Velg **Vis også nylige skriverjobber uten å legge dem til i Prosjekter** for å hente tilgjengelige jobber fra godkjente Bambu-printere. Dette er en midlertidig visning. Den oppretter ingen prosjekter, og samme skriverjobb telles bare én gang. En fullført jobb i skriverloggen betyr at skriveren ble ferdig. Du må selv vurdere resultatet.

### Gi et 3MF-prosjekt et eget navn

Åpne prosjektet, velg blyanten ved filnavnet og skriv for eksempel «Julenissen». Velg **Lagre**. Du kan søke etter både prosjektnavnet og originalfilnavnet i prosjektlisten og galleriet.

Navnet gjelder alle produksjonsrunder for denne modellen i det aktive biblioteket. Filen og koblingene til skriverjobbene er uendret. Velg blyanten og **Gjenopprett · 3MF** for å bruke filnavnet igjen.

### Sist brukt

Under **Prosjekter → Bibliotek → Alle** finner du snarveier til de tre siste prosjektene du åpnet eller lagret på denne enheten i det aktive biblioteket. En 3MF-snarvei viser produksjonsrunde og status. Hvis du åpner en arkivert runde, går snarveien tilbake til den runden. AMS-prosjekter åpnes i AMS-studio.

Raden skjules når du søker, velger et annet filter eller de samme prosjektene allerede er synlige i et lite bibliotek. Hvert prosjekt har én snarvei, uansett hvor mange runder det har.

### Prosjektetiketter

Velg etikettikonet ved siden av stjernen på et 3MF- eller AMS Studio-kort. Velg en eksisterende etikett eller skriv en ny, for eksempel «🎄 Jul». Velg **Legg til** for å legge inn flere og **Lagre** når du er ferdig. Du kan ha opptil 12 etiketter per prosjekt. Trykk på en merket etikett og lagre for å fjerne den fra bare dette prosjektet.

Velg en etikett over prosjektlisten eller i prosjektgalleriet for å filtrere. Trykk på den igjen for å vise alle etikettene. Du kan kombinere filteret med søk og favoritter i prosjektlisten. Etikettene lagres i biblioteket og gjelder alle rundene i prosjektet. For å endre navn eller farge eller fjerne en etikett i hele biblioteket, åpne **Prosjektinnstillinger → Administrer etiketter**. Kontroller antallet berørte prosjekter før du lagrer.

### Favoritter

Trykk på stjernen på et 3MF- eller AMS Studio-kort under **Prosjekter**. Velg **Favoritter** for å se de merkede prosjektene og søke i dem. Trykk på stjernen igjen for å fjerne merket.

Stjernen lagres i det aktive biblioteket. Den følger 3MF-prosjektet gjennom nye runder og arkivering. Hvert prosjekt vises én gang i favorittlisten. Du finner tidligere runder under **Arkivert**.

### Prosjektgalleri

Åpne **Prosjekter → Galleri** for å bla gjennom godkjente utskrifter. Velg år eller søk etter filnavn. Hvert prosjekt har ett kort per måned med utskrifter, også fra arkiverte runder. Datoen viser siste godkjente utskrift den måneden. **2×** betyr at du har godkjent to eksemplarer av det brettet. Feilprint blir liggende i historikken.

Velg **Prosjektalbum** for å bla gjennom månedene med bilder. Velg et flagg for å gå til prosjektet og måneden for utskrift nummer 1, 10, 25, 50 eller hvert hundretall. Nummereringen og totalene følger år, etikett og søk. En skriverjobb knyttet til flere prosjekter teller én gang i albumets total.

Albumet viser forbruk og tid for godkjente utskrifter med registrerte verdier. ≈ betyr anslag, og (2/3) betyr at to av tre utskrifter har data. Prosjektbilder følger modellen på tvers av måneder. Datoene gjelder utskriftene. Velg **Prosjektalbum** igjen for å vise hele galleriet.

Velg bildet eller et brett for å se det større. Du kan bytte mellom forsiden og brettene og åpne den aktuelle produksjonsrunden. Standardbildene kommer fra 3MF-filen og kan avvike fra den faktiske utskriften. Hvis forsiden mangler, viser galleriet et tilgjengelig brettbilde eller et symbol.

### Prosjektminne

Åpne en aktiv eller arkivert produksjonsrunde og velg **Prosjektminne**. Bla mellom egne bilder, 3MF-forsiden og brettene du har registrert utskrifter for. Bildene er felles for prosjektet. Datoer, printtid, filament og materialkostnad gjelder den valgte runden.

Når du har registrert utskrifter, kan du velge **Svinn** for å finne feilprint og mislykkede jobber i bretthistorikken. Totaltallene inkluderer fortsatt alle forsøk. Et tall som **2/3** betyr at to av tre jobber har data for den verdien. **≈** markerer anslag og **—** betyr at data mangler.

I **Prosjektnotat** kan du skrive ned innstillinger, fargevalg og hva du vil endre neste gang. Notatet lagres automatisk i biblioteket for den valgte runden. Når du starter en ny runde, kan du åpne forrige rundes notat under det tomme feltet. Du kan også redigere notater i arkiverte runder.

### Legg til egne prosjektbilder

Åpne prosjektet på datamaskinen og velg **Prosjektbilder → Velg bilde**. Du kan også overføre et bilde fra en tilkoblet mobil.

1. Åpne **Printere → Prosjektbilder** i Companion. Prøv **Ta bilde**. Hvis kameraet ikke åpnes, tar du bildet i kameraappen og bruker **Velg bilde**.
2. Sjekk forhåndsvisningen og trykk **Send bilde**. Bruk bare et nettverk du stoler på. HTTP sender bildet og koden ukryptert.
3. Skriv inn engangskoden under **Prosjektbilder** i riktig prosjekt på datamaskinen. Velg **Hent bilde** innen ti minutter. Koden brukes opp når du henter bildet.
4. Velg **Lagre** eller **Bruk som forside**. Du kan gå tilbake til den opprinnelige forsiden med **Gjenopprett · 3MF**.

Albumet lagres i det aktive biblioteket og gjelder alle rundene i prosjektet. Appen lagrer en nedskalert kopi og lar 3MF-filen være urørt. Behold originalbildet selv.

Velg **Beskjær bilde** på et bilde du har lagt inn. Flytt rammen og juster størrelsen, velg eventuelt et fast format og trykk **Lagre**. Du kan åpne beskjæringen på nytt og velge **Gjenopprett** for å gå tilbake til hele bibliotekbildet.

## Statistikk

[![Filamentforbruk fordelt på materiale og farge de siste 12 månedene](images/v0.60.0/nb/statistics.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/statistics.png)

Følg forbruk, lagerverdi og printerbruk. Velg en periode for å se tallene bak aktiviteten i verkstedet.

### Mitt printår

Velg **Statistikk → Mitt printår** og et kalenderår. Velg en måned for å se antall jobber på hver aktive dato. Fargene i paletten er sortert etter registrert vekt for ruller med kjent fargekode. De andre statistikkfanene beholder perioden du valgte der.

**Året mitt i 3D-print** viser årets mest brukte farge etter registrert vekt. Ruller med samme fargekode teller sammen. Hvis fargen har flere navn, vises fargekoden. Fargestripen viser fordelingen etter vekt blant kjente farger.

Velg **Årsplakat** for å lage en stående A4-plakat. Skriv din egen overskrift eller la feltet stå tomt for å bruke standardteksten. Velg lys eller mørk bakgrunn og en av fem paletter. **Hele året** viser årets statistikk og fargestripe uansett hvilke bilder du velger.

[![Forhåndsvisning av årsplakat med utskriftstall, felt for overskrift og fargepaletter](images/v0.50.0/nb/poster.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/refs/tags/v0.50.0/docs/images/v0.50.0/nb/poster.png)

Velg opptil fem prosjekter fra årets mosaikk. Hvis du allerede har valgt fem, fjern ett fra utvalget før du legger til et nytt. **Favoritter** erstatter utvalget med opptil fem av årets favoritter med flest godkjente brett. Velg kronen ved et prosjekt for å bruke det som hovedbilde. Uten bilder får du et grafisk motiv.

Slå på **Prosjektbilder** for å prioritere egne bilder. Har hovedprosjektet flere bilder, kan du velge mellom dem og et eventuelt 3MF-bilde. **Prosjektnavn** viser navn under bildene. Begge valgene er av når du åpner plakaten. **Gjenopprett** tilbakestiller plakaten uten å endre prosjektene.

Velg **Valgte prosjekter** for å beregne månedsdiagram, utskriftstid, forbruk og materialkostnad for utvalget i kalenderåret. Feilprint og mislykkede jobber inngår. Samme skriverjobb telles én gang, også når den er koblet til flere prosjekter. Prisene vises per valuta. En strek betyr at data mangler. «2/3 jobber» betyr at tallet bygger på to av tre jobber.

Under **Plakatmaler** skriver du inn et malnavn og velger **Lagre**. Velg en lagret mal for å hente fram overskrift, fargetema, statistikkvalg og prosjektrekkefølge. Malene er lokale for biblioteket på denne enheten. Ved bytte av år brukes bare prosjekter som finnes i årets mosaikk. Tallet ved malen viser hvor mange som er tilgjengelige. Tallene beregnes på nytt. Egne bilder og prosjektnavn må aktiveres på nytt. Du blir bedt om å bekrefte før du erstatter eller fjerner en mal.

Velg **Lagre PNG i Nedlastinger** for å lagre plakaten lokalt i 2480 × 3508 piksler med 300 dpi. Se gjennom bilder og navn før du deler filen.

I mosaikken får hvert 3MF-prosjekt i biblioteket med godkjente utskrifter i året én plass. Prosjektet med flest godkjente brett vises først. Bla med pilene og velg et bilde for å åpne prosjektalbumet i den siste måneden du godkjente et brett for prosjektet det året. Egne prosjektbilder kan være tatt et annet år.

Kalenderen teller avsluttede skriverjobber på lokal sluttdato og manuelt loggede jobber på registreringsdato. Hver jobb telles én gang uansett antall ruller. Bare jobber med kjent varighet bidrar til utskriftstid og lengste utskrift. Hver rull som ble merket tom, telles én gang per år.

Prosjektkortet bruker prosjekter i det aktive biblioteket, også arkiverte runder. Et prosjekt teller én gang i året det siste nødvendige brettet ble godkjent, basert på brettets utskriftsdato. Største prosjekt har flest godkjente brett i året. Antall deler er et anslag fra objektlisten i 3MF-filen. Utelatte objekter og sammensatte modeller kan gi avvik. Hvis eldre importer mangler objektantall, viser kortet hvor mange brett som har data.

### Produksjon

Velg **Statistikk → Produksjon** og en periode. Fanen samler jobber du har registrert i prosjekter i det aktive biblioteket, også fra arkiverte runder. Velg 12 måneder for å sammenligne måneder med registrerte jobber. Skriverjobber følger sluttidspunktet og manuelle jobber følger tidspunktet du registrerte dem.

I **Mitt printår · Prosjekter** viser lengden på hvert fargefelt hvor mange jobber som ble registrert den måneden. Velg en måned for å se prosjektene, antall printdager og svinn. Pokalen tar deg tilbake til måneden med flest jobber i det viste året innenfor perioden. Ved likt antall velges den nyeste måneden.

Årshjulet følger rapporteringsperioden og valgt etikett. Hvis perioden går over nyttår, kan du veksle mellom årene med jobbregistreringer. Velg januar–desember i menyen for å bruke et helt kalenderår i hele rapporten.

Under **Prosjektetiketter** kan du velge et kort for å filtrere detaljene nedenfor. Velg **Alle** for å se hele perioden igjen. Dagens etiketter gjelder også for arkiverte runder. En utskrift merket både «Jul» og «Gaver» vises på begge kortene og telles én gang i totalen.

Et komplett sett teller i perioden der det siste nødvendige brettet i samme runde ble registrert som vellykket. Hvis du printet tre brett i november og det fjerde i desember, får desember ett sett. Forbruk, utskriftstid og materialkostnad følger de registrerte jobbene i hver måned, inkludert feilprint. Den grønne delen av stolpen viser godkjente jobber og den oransje viser svinn.

**Svinn i vektprosent** viser hvor stor del av det registrerte forbruket som gikk til mislykkede jobber og feilprint. Et godkjent omtrykk inngår i totalforbruket. Periodens prosent beregnes av samlet vekt. En strek betyr at grunnlaget mangler. Ved delvis dekning viser for eksempel (2/3) at to av tre jobber har data. Materialkostnaden bygger på registrerte innkjøpspriser og vises per valuta.

Filamentlisten teller hvert registrerte filament én gang per feiljobb, også når flere ruller av samme type og farge ble brukt. En flerfarget jobb kan derfor stå på flere rader. **Ukjent** omfatter jobber uten lagrede filamentnavn, blant annet eldre koblinger. Listen viser hvor ofte filamentet var i bruk da noe gikk galt. Årsaken kan for eksempel være feil fargevalg.

## Innstillinger

[![Generelle innstillinger med forhåndsvisning av temaer og valg av språk](images/v0.60.0/nb/settings.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/settings.png)

Velg språk, tema, grenser for lav beholdning og filamentstandarder. Aktiver Bambu Live og deling av biblioteket når du trenger det.

Under **Innstillinger → Generelt → Hjelp** åpner **Produktomvisning** det nyeste bildegalleriet. **Brukermanual** viser versjonsnummeret og åpner veiledningen for versjonen du har installert. **Nyeste brukerveiledning** har de siste rettelsene og kan beskrive funksjoner som kommer i en senere utgave. Testbygg og utviklingsbygg åpner den nyeste veiledningen direkte.

I 0.50.0 åpner hjelpelenkene fortsatt dokumentasjonen fra utgivelsen. Du finner alltid [det nyeste bildegalleriet og begge veiledningene på GitHub](https://github.com/bliatun-code/Filament-Manager/blob/main/README.md).

## Companion i nettleseren

[![Filamentlageret i en nettleser på datamaskinen](images/v0.60.0/nb/companion-desktop.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/companion-desktop.png)

Aktiver Companion under Bibliotek og Companion, og åpne en parringslenke eller skann QR-koden. Godkjente nettlesere bruker samme bibliotek og kan sperres fra verten.

Nye enheter kan endre biblioteket. Vil du at en enhet bare skal kunne se, slår du på **Bare lesetilgang** for den under **Parede klienter** på verten. Det gjelder med en gang, også for parede klienter på datamaskin. Enheten kan fortsatt se og eksportere alt.

## Companion på nettbrett

[![Fremdrift og innlastede ruller for Borealis på nettbrett](images/v0.60.0/nb/companion-tablet.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/companion-tablet.png)

Bruk nettbrettvisningen til å sjekke printerspor og velge filament ved printeren. Verten må være på og tilgjengelig i lokalnettet.

## Companion på mobil

[![Filamentlageret på mobil](images/v0.60.0/nb/companion-mobile.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/nb/companion-mobile.png)

Finn en rull, oppdater vekten eller håndter et utlån fra mobilen. I listen ved siden av søkefeltet kan du velge å se bare ruller med lav beholdning, utlånte ruller eller ruller som står i en printer. For å finne en Bambu-rull kan du skrive den femsifrede filamentkoden i katalogsøket. Bruk [skanneren i skrivebordsappen](CAMERA_AND_BATCH_SCANNING.md) til strekkoder på eskene. Du kan også [ta prosjektbilder](#legg-til-egne-prosjektbilder) med mobilen. **Historikk** i rulldetaljene begynner med den siste vektmålingen. Trykk på knappen med plusstegn for å se de eldre.

Mister du tilgang, ber du om den på nytt og skriver inn den sekssifrede koden etter godkjenning på verten.

## Hold vektene og dataene nyttige

Det er valgfritt å veie når du bytter rull, også for Generic og eSUN. Vil du registrere en veiing, velger du **Oppdater vekt** på rullen i sporet eller åpner rullen i lageret etter uttak. Oppgi totalvekten med spolen og kontroller tomspolevekten. Appen trekker fra tomspolevekten og lagrer resten som gjenværende filament. Dette korrigerer rullens vekt i lageret. I rulldetaljene lagres vekten for seg når du velger **Oppdater vekt**. **Lagre endringer** gjelder de andre feltene.

## Forny tilgang eller ta sikkerhetskopi

Godkjente nettlesere fornyes automatisk med en løpende gyldighet på ett år.
En reaktiveringskode gjelder i fem minutter og gir maksimalt tre forsøk.
Godta bare enheter du kjenner. Parringslenke og QR-kode kan fortsatt brukes.

Før du oppdaterer, går du til **Innstillinger → Programvedlikehold** og velger **Eksporter full sikkerhetskopi (JSON)**. Når du gjør dette fra en paret klient, lager verten kopien og klienten laster den ned. Velg **Valider sikkerhetskopi** og åpne den nedlastede fila for å kontrollere den. Oppbevar kopien på et privat sted.

Oppdater verten først og deretter klientene. Lag en ny v2-kopi og kontroller antall prosjekter, bilder, lagrede 3MF-filer og arkiverte brett. Format v2 omfatter også prosjektplaner, utskriftshistorikk, lager, skriveroppsett og papirkurven. Eksterne filer, passord og enhetskoblinger følger ikke med.

En eldre v1-kopi mangler prosjektdata. Gjenopprett den i et nytt, tomt bibliotek før du slår på automatisk utskriftshistorikk. Selv om prosjektlisten er tom, kan aktiv historikk, arkiverte brett eller prosjekter i papirkurven hindre gjenoppretting. Bruk **Gjenopprett** i papirkurven hvis prosjektet fortsatt ligger der. Du trenger en versjon som støtter papirkurven for å lese en kopi med slike prosjekter.

### Automatiske sikkerhetskopier

Åpne **Innstillinger → Bibliotek og Companion → Bibliotekstatus → Administrer sikkerhetskopier**. Maskinen som har biblioteket, tar kopiene. Klienten kan være slått av. Oppdater begge maskinene for å kunne styre planen fra klienten. Har du allerede valgt en mappe i Programvedlikehold, finner du den her også.

1. **På verten** eller en frittstående maskin oppretter du en privat mappe, gjerne på en egen disk. Velg **Legg til mappe for sikkerhetskopier**, skriv inn hele stien og velg **Legg til**. Hopp over dette hvis mappen allerede står på listen.
2. **På en paret skrivebordsklient** åpner du **Administrer sikkerhetskopier** for å se klientkoden. På verten åpner du **Klienttilgang til sikkerhetskopier**, sammenligner kodene og velger **Gi tilgang** for riktig enhet. Bekreft og velg deretter **Oppdater status** på klienten. Tilgangen lar klienten endre planen og laste ned hele kopier fra mappene på listen. Verten kan når som helst trekke tilbake tilgangen.
3. **På valgfri maskin** velger du en mappe og bekrefter **Bruk denne mappen**. Når første kopi er lagret og kontrollert, er planen aktiv. Sjekk tidspunkt, størrelse og ledig plass på disken.

Mens appen kjører, lager den en **ukryptert** kopi per UTC-døgn. Den beholder sju dagskopier og inntil fire eldre ukekopier. **Ta sikkerhetskopi nå** lagrer en ny kopi i den valgte mappen, også når planen er slått av. En ny kopi erstatter forrige dagskopi fra samme UTC-døgn. **Slå av** stopper planen og beholder filene.

Under **Lagrede sikkerhetskopier** kan du velge **Valider sikkerhetskopi** for å kontrollere en kopi på verten eller **Last ned kopi** for å lagre den på denne maskinen. Oppbevar nedlastede kopier privat. Ved mappebytte blir filene liggende i den gamle mappen. Bare verten eller en frittstående maskin kan legge til og fjerne mapper. Filene blir liggende på disken selv om du fjerner mappen fra listen.

Uten forbindelse til verten kan klienten vise en merket status fra samme økt. Koble til igjen for å gjøre endringer. Hvis verten ikke bekrefter en endring, velger du **Oppdater status** og sjekker resultatet før du prøver igjen.

### Rediger lageret i et regneark

Åpne **Innstillinger → Programvedlikehold** og velg **Eksporter lager CSV** for å lagre én rad per rull. Rediger filen og hent den inn igjen med **Importer sikkerhetskopi/datafil**. En rad med en kjent `spool_id` oppdaterer rullen, og en ny ID oppretter en ny rull. Ruller som ikke står i filen, blir ikke endret. Ta en full sikkerhetskopi først.

Filer med semikolon fungerer også. I slike filer leser appen priser som `249,50`, datoer som `30.09.2026` og `SANN` og `USANN` fra Excel. En pris som `1.250` stopper importen, fordi den kan bety to ulike beløp.

Lagre filen som **CSV UTF-8**. Appen avviser andre tegnsett, fordi bokstaver som å og ø ellers går tapt.

### Gjenoppretting

**Gjenopprett et manglende prosjekt** viser modellfilnavn og kort ID for prosjekter som mangler i det samme biblioteket. Velg en v2-kopi, et prosjekt og **Gjenopprett**. Prosjektets egne data, bilder og eventuell lagret 3MF hentes tilbake uten å endre lageret eller felles skriverhistorikk.

**Full gjenoppretting** erstatter biblioteket. Ta en fersk kopi først. Valider fila, velg import på verten eller den frittstående maskinen og bekreft. Kontroller skriverforbindelser, klientkoblinger og automatisk sikkerhetskopiering etterpå. Mappestien og tidsplanen følger ikke med til et nytt bibliotek.
