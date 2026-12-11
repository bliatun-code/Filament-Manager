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

Se tilgjengelige ruller, lastede printere og lav beholdning samlet. Kjøpsforslagene er kollapset til du trenger dem.

### Kontrollrom

Velg en skriver i sidefeltet på **Oversikt** for å se tildelte ruller og utskriftshistorikk. Oversikten viser én skriver om gangen og husker valget for dette biblioteket når du åpner appen igjen. For en skriver med Bambu Live ser du også fremdrift og temperaturer.

[![Benchy skrives ut på Brutus, med forbruksgrafen under skriverkortet](images/v0.39.0/nb/overview.png)](images/v0.39.0/nb/overview.png?raw=true)

**Modell og kamera** er slått av som standard for hver skriver. Du kan endre innstillingen på verten eller på en enkeltstående maskin. På en paret skrivebordsklient er avkrysningsboksen låst.

1. Åpne **Innstillinger → 3D-printere** og velg **Rekonfigurer** ved siden av skriveren.
2. Under **Live Bambu-status** må **Aktiver live-status** være krysset av. Da vises valget **Modell og kamera**.
3. Kryss av for **Modell og kamera** og velg **Lagre endringer**.

- **Modell** viser et bilde av den aktive platen fra utskriftsfilen. Når skriveren er ledig, ser du den sist fullførte platen hvis et bilde er tilgjengelig. Under **Utskriftshistorikk** ser du når den siste jobben ble avsluttet.
- **Kamera** viser et stillbilde med tidspunktet da det ble tatt. Du kan også trykke på modellbildet for å åpne kameraet. Velg **Oppdater** for å hente et nytt bilde, velg et intervall på 10, 30 eller 60 sekunder, eller velg **Live** for fortløpende bilder. Automatisk oppdatering tar pause når du forlater kameravisningen eller skjuler vinduet.

[![Kamerabilde av Benchy på byggeplaten](images/v0.39.0/nb/overview-camera.png)](images/v0.39.0/nb/overview-camera.png?raw=true)

En paret skrivebordsklient henter bildene fra verten. Hvis forbindelsen brytes, kan klienten hente nye bilder når verten er tilgjengelig igjen. Så lenge det samme klientvinduet er åpent, gjenopptar Oversikt visningen og intervallet du valgte for den skriveren, også etter omstart av verten.

#### Ser du temperaturer, men ingen bilder?

- **Begge fanene mangler.** Sjekk at **Modell og kamera** er slått på for den valgte skriveren. Bruker du en klient, sjekk forbindelsen til verten og kontroller innstillingen på verten.
- **Modellbildet mangler.** På nyere skrivere kan du slå på **Print Options → Store Sent Files on External Storage** på skriveren og sette inn et støttet SD-kort eller en USB-enhet slik at Filament Manager får lest utskriftsfilen.
- **Kamerabildet mangler.** Åpne **Kamera** og velg **Oppdater**. Kamerabilder støttes på P1P, P1S, A1 og A1 mini. På skrivere med RTSPS-kamera, som X1 Carbon, er bare modellvisningen tilgjengelig.

## Lager

[![Rullkort med farger, plassering og gjenværende vekt](images/v0.40.0/nb/inventory.png)](images/v0.40.0/nb/inventory.png?raw=true)

Søk eller filtrer etter materiale og farge, og åpne en rull for å se plassering og gjenværende vekt. Utlån, lokasjoner og bestillinger har egne faner i Lager.

Klikk på antallet ruller ved en lokasjon for å se hva som står der eller har lokasjonen som hjemmeplassering. Du kan søke i alle rullene som er knyttet til lokasjonen, også dem som ligger på neste side.

### Bruk lagerfargene i Bambu Studio på Mac

1. Velg **Eksporter fargepalett til Bambu Studio** i Lager. Du får én `.clr`-fil per merke i en ny mappe under **Nedlastinger**. Eksporten bruker alle tilgjengelige ruller, også de som står i en printer, uavhengig av søk og filtre. Like ruller deler fargeoppføring.
2. Åpne AMS-sporet i Bambu Studio, velg materialprofil, og trykk **+** i fargevelgeren. Velg **Fargepaletter → … → Åpne…** og åpne filen for merket, for eksempel `Filament Manager - eSUN.clr`.
3. Velg filamentet ved navn og bekreft. For en tofarget rull som **PLA-Silk Magic · Gold Silver** kan du velge en av de to lagrede fargekodene. Live MQTT bruker fargen sammen med materialprofilen når det leter etter rullen i lageret.

Du kan også eksportere filene på Windows og ta dem med til en Mac. Bambu Studio på Mac åpner navngitte paletter i [fargevelgeren i macOS](https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/DrawColor/Concepts/AboutColorLists.html).

## Printere

[![Brutus skriver ut Benchy med kobberfarget PLA fra AMS-spor 3](images/v0.40.0/nb/printers.png)](images/v0.40.0/nb/printers.png?raw=true)

### Sett inn eller identifiser en rull

Åpne sporet under **Printere**. Bruk **Velg rull** for et ledig spor, **Bytt rull** for å endre tildelingen eller **Tomt spor** i rullvelgeren for å legge rullen tilbake på lager. Alle tre valgene beholder registrert vekt. Når du selv velger en rull uten RFID, husker appen valget for den aktuelle AMS-palettfargen. Tømmer du sporet selv, venter appen på tegn til et fysisk bytte før den tildeler en umerket rull på nytt.

En fersk avlesning av en registrert RFID identifiserer rullen automatisk. Leser AMS en ny, uregistrert RFID, frigjøres den gamle tildelingen. Velg **Koble observert rull** for å registrere brikken.

- **Rullen finnes i lageret.** Sjekk fargen og rullreferansen blant de foreslåtte Bambu-rullene, og velg **Lagre RFID**. Appen kobler brikken til denne rullen og tildeler den til sporet.
- **Ny rull.** Velg produktet fra Bambu-katalogen i samme rullvelger. Hvis forslaget avviker fra rullen du har, kan du søke etter materiale, farge eller filamentkode. Når du bekrefter, opprettes én rull med den avleste RFID-en og tildeles sporet. Et ferskt AMS-estimat gir rullen en restvekt i gram.

### Gjenkjenn en rull uten RFID

Selv uten RFID kan AMS rapportere filament-ID-en for profilen som er valgt i sporet. Filament Manager kjenner igjen 103 systemmaterialer fra Bambu Studio, også på en vert uten Studio installert. Samme ID gjelder på tvers av skrivere og dysestørrelser som støtter materialet. For egendefinerte ID-er kan appen slå opp profilen hvis den er lagret i Bambu Studio på verten som mottar MQTT. Studio kan være lukket.

Systemprofilen `GFL03` angir for eksempel eSUN PLA+. Hvis Beige er den eneste tilgjengelige rullen i denne serien som passer palettfargen, kan appen tildele Beige automatisk.

#### Generic-profiler og rullvalg

Med en innebygd Generic-profil og en fersk AMS-melding uten RFID sammenligner Filament Manager rapportert materiale, variant og farge med tilgjengelige ruller fra andre produsenter enn Bambu. For profilene nedenfor må rullen ha én lagerfarge med en avstand på høyst 13 fargepoeng fra AMS-fargen. Appen kan tildele et ledig spor automatisk når bare én rull passer. Se [listen over de 30 innebygde Generic-profilene med filament-ID](development/ARCHITECTURE.md#built-in-generic-filament-ids).

Hvis flere ruller passer, kan appen velge en påbegynt rull når alle kandidatene er samme produkt og farge og lageret viser at alle de andre er fulle og ubrukte. Har du to identiske kilosruller, én med 200 g igjen og én ubrukt med 1 000 g, velger appen rullen med 200 g. Hvis ulike produkter passer, flere ruller er påbegynt eller det er usikkert hvilke som er brukt, velger du den fysiske rullen etter referansen i rullvelgeren.

| Bambu Studio-profil | Eksempel |
| --- | --- |
| Generic PLA (`GFL99`) | Appen kan velge eSUN PLA-Marble Grey automatisk. Hvis Metal Silver også passer til den rapporterte gråfargen, foreslås begge rullene. |
| Generic PETG (`GFG99`) | En blå eSUN PETG+HS kan være kandidat sammen med vanlig PETG i den valgte fargen. |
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

Under oppvarming kan skriveren fortsatt vise den forrige rullen. Bytter den for eksempel fra A2 til A3 før første lag og bruker den registrerte rullen i A3 gjennom hele utskriften, føres plateforbruket på A3 alene. En rull som blir stående i materen når utskriften begynner, kan telle selv om skriveren melder første lag og aktivt spor i separate meldinger.

Når utskriften fullføres, registreres hele den planlagte vekten for platen. Hvis filen er utilgjengelig eller flere plater fortsatt passer, står gramestimatet som ukjent. Ved bekreftet avbrudd eller feil bruker appen siste fremdrift meldt innen tre minutter før stopp. For eksempel gir 50 % av en plate på 11,39 g et estimat på 5,695 g. Et bekreftet avbrudd ved 0 % kan gi 0 g. Mangler platen eller en gyldig fremdriftsmelding ved avbrudd, står forbruket som ukjent. Et registrert forbruk beholdes ved ny tilkobling eller omstart av appen. En bekreftet ny utskrift av samme fil teller som en egen jobb.

For en fullført plate med flere filamenter oppgir filen hver andel, og skriveren kobler filamentene til AMS-sporene. Appen trekker de andelene den kan knytte til rullene som matet utskriften. En uavklart andel inngår fortsatt i jobbsummen.

Ved avbrudd bruker appen den meldte fremdriften til å anslå forbruket. Har appen fulgt utskriften siden oppstart og sett at bare én kjent rull har matet, føres estimatet på den rullen, opptil rullens planlagte andel av hele platen. Eksempelvis gir 55 % av 8,83 g et estimat på 4,857 g. Hvis bare A2 har matet og filen planla 5,34 g fra A2, føres 4,857 g på A2 og 0 g på A3.

Når alle planlagte spor har matet, fordeler appen det anslåtte forbruket i forhold til den planlagte vekten for hvert filament. Et avbrudd ved 10 % av en plate på 50,11 g gir for eksempel et jobbestimat på 5,011 g. Hvis begge rullene starter uten avrundingsrest og AMS ikke korrigerer vekten underveis, blir fordelingen slik.

| Rull | Planlagt for platen | Anslått ved 10 % | Lagertrekk | Rest til neste utskrift |
| --- | ---: | ---: | ---: | ---: |
| A2 | 22,48 g | 2,248 g | 2 g | +0,248 g |
| A3 | 27,63 g | 2,763 g | 3 g | −0,237 g |

Neste gang rullen brukes, regner appen med 0,248 g ekstra for A2 eller 0,237 g mindre for A3 før den avrunder lagertrekket. Hvis appen kobler seg til midt i en flerfargeutskrift og bare ser ett spor mate, står jobbens anslåtte forbruk ufordelt.

### Kontroller restvekten

Plausible AMS-avlesninger kan korrigere restvekten på en rull uavhengig av jobbhistorikken. Når utskriften avsluttes, registrerer appen plateforbruket én gang og trekker den delen som gjenstår på hver identifisert rull. En plate på 7,68 g gir dermed 7,68 g på jobben. Hvis rullen starter uten avrundingsrest og en AMS-korreksjon allerede har trukket 5 g under utskriften, gjenstår 3 g å trekke fra lageret.

Lageret viser hele gram. Appen tar med avrundingsresten videre på den samme fysiske rullen. Ti nye utskrifter på 0,40 g fra én kjent rull reduserer restvekten med til sammen 4 g. Hver jobb beholder sitt eget estimat på 0,40 g i historikken. Statistikken summerer filestimatene før totalsummen avrundes til hele gram. Lageret begynner å samle avrundingsrest med utskrifter som avsluttes etter oppdateringen. Tidligere utskrifter og lagertrekk beholdes slik de ble registrert.

Har du skrevet ut mens Filament Manager var avslått, kan neste AMS-estimat avvike fra lageret. Appen venter på bekreftelse av et stort avvik på samme RFID-rull. En fullført ny avlesning, bruk i en senere utskrift eller tre samsvarende rapporter med minst fem minutter mellom hver kan bekrefte endringen. På en kilosrull kan avlesningene variere med opptil 20 g. Dette korrigerer restvekten i lageret. En utskrift som foregikk i sin helhet mens appen var frakoblet, kan ikke rekonstrueres fra vektforskjellen. Vil du bruke et ferskt estimat selv, åpner du **Oppdater vekt → Bruk AMS-estimat** på den RFID-identifiserte rullen.

### Når en rull går tom

Ved automatisk rullbytte kan AMS anslå at den oppbrukte rullen fortsatt har for eksempel 10 g igjen. Når Bambu Live mottar printerens melding om automatisk bytte fra et kjent spor, beholder rullen plassen sin med sist registrerte vekt. Hvis meldingen uteblir, kan appen også kjenne igjen byttet når sporet går tomt og en RFID-identifisert rull av samme katalogvariant overtar innen tre minutter i samme utskrift. Plasseringen bevares etter omstart.

Når du tømmer materialprofilen for en rull uten RFID i Bambu Studio mens skriveren er ledig, går rullen tilbake på lager med samme restvekt så snart AMS bekrefter den tomme profilen. Dette gjelder også en rull du selv valgte fra kandidatlisten. Du kan tildele en ny rull selv om filament fortsatt står fysisk i sporet.

Hvis en delmelding utelater rullens identitet eller materiale mens siste AMS-maske fortsatt viser filament der, beholder appen tildelingen til den får tydeligere informasjon. En tildelt rull på 0 g beholder også plassen sin når AMS bekrefter tomt spor, selv om selve byttet ikke ble observert.

Rullen vises under lav beholdning når vekten er innenfor den valgte grensen. Når du tar ut rullen, kan du frigjøre sporet under **Printere** eller velge **Marker som oppbrukt (tom)** i Lager. Leser AMS en annen RFID i sporet først, overtar den nye rullen plassen hvis den er registrert. En ukjent RFID frigjør den gamle tildelingen.

### Lagre MQTT-diagnostikk

«Start innsamling» under MQTT-diagnostikk samler statusbildene som når appen. CSV-eksporten kan mangle kortvarige felt, mellomverdier og gjentakelser mellom to oppdateringer. På en paret klient inneholder statusbildet bare opplysningene som verten deler. Et felt som mangler i eksporten, kan ha vært sendt av skriveren. Et statusbilde kan også inneholde felt fra tidligere meldinger. Velg **Eksporter CSV** før du går ut av Innstillinger eller lukker appen for å ta vare på opptaket.

## Statistikk

[![Filamentforbruk fordelt på materiale og farge de siste 12 månedene](images/v0.40.0/nb/statistics.png)](images/v0.40.0/nb/statistics.png?raw=true)

Følg forbruk, lagerverdi og printerbruk. Velg en periode for å se tallene bak aktiviteten i verkstedet.

## Innstillinger

[![Generelle innstillinger med forhåndsvisning av temaer og valg av språk](images/v0.40.0/nb/settings.png)](images/v0.40.0/nb/settings.png?raw=true)

Velg språk, tema, grenser for lav beholdning og filamentstandarder. Aktiver Bambu Live og deling av biblioteket når du trenger det.

## Companion i nettleseren

[![Filamentlageret i en nettleser på datamaskinen](images/v0.39.0/nb/companion-desktop.png)](images/v0.39.0/nb/companion-desktop.png?raw=true)

Aktiver Companion under Bibliotek og webapp, og åpne en parringslenke eller skann QR-koden. Godkjente nettlesere bruker samme bibliotek og kan sperres fra verten.

## Companion på nettbrett

[![Fremdrift for Benchy og innlastede ruller på nettbrett](images/v0.39.0/nb/companion-tablet.png)](images/v0.39.0/nb/companion-tablet.png?raw=true)

Bruk nettbrettvisningen til å sjekke printerspor og velge filament ved printeren. Verten må være på og tilgjengelig i lokalnettet.

## Companion på mobil

[![Filamentlageret på mobil](images/v0.39.0/nb/companion-mobile.png)](images/v0.39.0/nb/companion-mobile.png?raw=true)

Finn en rull, oppdater vekt eller håndter et utlån fra mobilen. Mister du tilgang, ber du om den på nytt og skriver inn den sekssifrede koden etter godkjenning på verten.

## Hold vektene og dataene nyttige

Det er valgfritt å veie når du bytter rull, også for Generic og eSUN. Vil du registrere en veiing, velger du **Oppdater vekt** på rullen i sporet eller åpner rullen i lageret etter uttak. Oppgi totalvekten med spolen og kontroller tomspolevekten. Appen trekker fra tomspolevekten og lagrer resten som gjenværende filament. Dette korrigerer rullens vekt i lageret.

## Forny tilgang eller ta sikkerhetskopi

Godkjente nettlesere fornyes automatisk med en løpende gyldighet på ett år.
En reaktiveringskode gjelder i fem minutter og gir maksimalt tre forsøk.
Godta bare enheter du kjenner. Parringslenke og QR-kode kan fortsatt brukes.

Eksporter full sikkerhetskopi under **Innstillinger → Programvedlikehold** før du
flytter eller gjenoppretter et bibliotek. Oppdater vert og klienter sammen.
