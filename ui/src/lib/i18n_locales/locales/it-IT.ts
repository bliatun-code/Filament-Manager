import type { DictionaryNode } from "../../i18n_types";

export const itITDictionary: DictionaryNode = {
    access: {
      "title": "L’accesso deve essere rinnovato",
      "body": "Chiedi all’host di autorizzare nuovamente questo browser.",
      "deviceName": "Nome del dispositivo",
      "nameHint": "Il nome serve solo ad aiutare l’host a riconoscere il dispositivo.",
      "request": "Richiedi nuovamente l’accesso",
      "pendingTitle": "Richiesta inviata",
      "pendingBody": "L’accesso deve essere autorizzato in Filament Manager sul computer host.",
      "waiting": "In attesa dell’host…",
      "codeTitle": "Inserisci il codice dell’host",
      "codeLabel": "Codice monouso",
      "codeHint": "Sei cifre. Il codice è valido per cinque minuti.",
      "confirm": "Conferma accesso",
      "badCode": "Codice errato. Restano {count} tentativi.",
      "rejected": "La richiesta è stata rifiutata.",
      "expired": "La richiesta è scaduta. Richiedi nuovamente l’accesso.",
      "locked": "Tre tentativi errati. Richiedi nuovamente l’accesso.",
      "cancelled": "La richiesta è stata annullata.",
      "cancel": "Annulla richiesta",
      "otherWay": "Usa un link di abbinamento",
      "fallback": "Apri un nuovo link di abbinamento o scansiona il suo codice QR in Libreria e app web sull’host.",
      "banner": "Richieste di accesso del browser: {count}",
      "open": "Visualizza richieste",
      "hostTitle": "Richieste di accesso del browser",
      "trust": "Il nome è fornito dal dispositivo. Autorizza solo dispositivi che riconosci.",
      "actionFailed": "La richiesta è cambiata o il servizio non è disponibile. Riprova.",
      "reject": "Rifiuta",
      "approve": "Consenti accesso",
      "shareCode": "Comunica questo codice alla persona che usa il dispositivo che ha richiesto l’accesso."
    },
  app: {
    iconAlt: "Icona Filament Manager",
    loadingPage: "Caricamento pagina...",
    navigation: "Navigazione",
    skipToMainContent: "Passa al contenuto principale",
    title: "Filament Manager",
  },
  chart: {
    at: "A",
    consumed: "Consumato sul grafico",
    latest: "Ultimo",
    noSamples: "Nessun campione di peso ancora.",
    range: "Allineare",
    rollUsageAria: "tabella di utilizzo della bobina",
    totalConsumed: "totale consumato",
  },
  common: {
    actions: "Azioni",
    active: "Attivo",
    add: "Aggiungere",
    all: "Tutto",
    archive: "Archivia",
    archived: "Archiviato",
    cancel: "Annulla",
    close: "Vicino",
    back: "Indietro",
    continue: "Continua",
    create: "Crea",
    copied: "Copiato",
    copyFailed: "Copia non riuscita",
    daysAgo: "{count} giorni fa",
    daysShort: "D",
    discontinued: "Fuori produzione",
    exportCsv: "Esporta CSV",
    exportJson: "Esporta JSON",
    hide: "Nascondere",
    hoursAgo: "{count} ore fa",
    hoursShort: "H",
    justNow: "proprio adesso",
    loading: "Caricamento...",
    loadingPrinters: "Caricamento stampanti...",
    minutes: "min",
    minutesAgo: "{count} minuti fa",
    off: "Spento",
    on: "SU",
    refresh: "Aggiorna",
    rename: "Rinomina",
    remove: "Rimuovere",
    restore: "Ripristina",
    save: "Salva",
    selected: "Selezionato",
    show: "Spettacolo",
    status: "Stato",
    optional: "Facoltativo",
    unknown: "Sconosciuto",
  },
  dashboard: {
      "spoolsOnHand": "Bobine in magazzino",
      "outboundLoans": "Bobine prestate",
      "outboundLoansSubtitle": "Prestiti in uscita attivi",
      "usageLast30Days": "Consumo degli ultimi 30 giorni",
      "noLowStock": "Nessuna bobina con scorte basse.",
      "printerUsageSummary": "{count, plural, one {# lavoro} other {# lavori}} · {grams} utilizzati",

    "overviewDetailsUnavailable": "I dettagli non sono disponibili in questa istantanea. Aggiorna per caricarli.",
    "libraryDetails": "Configurazione e dettagli della libreria",
    "showOlderActivity": "Mostra attività precedenti",
    "followUpTitle": "Da seguire",
    "lowStockOverviewHint": "Bobine alle soglie di scorta bassa o al di sotto.",
    "controlRoom": "Sala di controllo",
    "currentJob": "Stampa in corso",
    "printerHistory": "Cronologia di stampa",
    "modelView": "Modello",
    "cameraView": "Videocamera",
    "openCamera": "Apri videocamera",
    "noModelImage": "Immagine del modello non disponibile",
    "waitingForModelImage": "In attesa dell’immagine del modello…",
    "noCameraImage": "Immagine della videocamera non disponibile",
    "frameInterval": "Intervallo di aggiornamento",
    "liveFrames": "In diretta",
    "mediaUnsupported": "Non disponibile su questa stampante",
    "printerManualSetup": "Configurazione manuale",
    "printerLiveUnavailable": "Stato in tempo reale non disponibile",
    "printerSavedSetup": "Configurazione stampante salvata",
    "printerOffline": "Stampante disconnessa",
    "printerStale": "I dati in tempo reale non sono aggiornati",
    "printerTrustRequired": "Verifica connessione in tempo reale",
    "printerLiveDisabled": "La connessione in tempo reale non è attivata",
    "printerAssignedFilament": "Filamento assegnato",
    "printerNoAssignedFilament": "Nessuna bobina assegnata",
    "printerOpen": "Apri stampanti",
    "printerPrintProgress": "Avanzamento della stampa",
    "printerRemaining": "Tempo rimanente: {time}",
    actionRequiredTitle: "Richiede attenzione",
    actionRequiredHint:
      "Controlla scorte basse, prestiti scaduti, acquisti in arrivo e problemi di attendibilità delle stampanti in un unico punto.",
    actionSnapshotAgeUnknown: "Ora di inizio sconosciuta · aggiornato in questa istantanea",
    actionCreatedAt: "Creato",
    actionLowStockReason:
      "{count, plural, one {# bobina è} other {# bobine sono}} pari o sotto la soglia; il livello più basso è {remaining} su {threshold}.",
    actionOverdueReason:
      "Il prestito attivo a {name} ha superato la data di restituzione prevista.",
    actionOnOrderReason:
      "{count, plural, one {# bobina è ordinata ed è} other {# bobine sono ordinate e sono}} pronte per la ricezione da Acquisti.",
    actionPurchaseAdded: "Aggiunto alla lista dei desideri / ordine.",
    actionPurchaseReused: "È già presente nella lista dei desideri / ordine.",
    lowStockSuggestionCount:
      "{count, plural, one {# suggerimento per scorte basse} other {# suggerimenti per scorte basse}}",
    lowStockHiddenCount:
      "{count, plural, one {# nascosto} other {# nascosti}}",
    lowStockSuggestionsTitle: "Suggerimenti per scorte basse",
    lowStockSuggestionsHint:
      "Queste sono proposte facoltative di acquisto. Nascondi quelle che non intendi sostituire oppure aggiungile alla lista dei desideri quando ti sono utili.",
    hideLowStockSuggestions: "Nascondi suggerimenti",
    showLowStockSuggestions: "Mostra suggerimenti",
    lowStockSuggestionHidden: "Il suggerimento per {name} è stato nascosto su questo dispositivo.",
    lowStockUndo: "Annulla",
    lowStockSuggestionReason:
      "{count, plural, one {# bobina è pari o sotto la soglia; il livello più basso è {remaining} g su {threshold} g.} other {# bobine sono pari o sotto la soglia; il livello più basso è {remaining} g su {threshold} g.}}",
    queueLowStockSuggestionAria: "Aggiungi {name} alla lista dei desideri o a un ordine",
    queueLowStockSuggestion: "Aggiungi alla lista dei desideri / ordine",
    hideLowStockSuggestionAria: "Nascondi il suggerimento per {name} su questo dispositivo",
    hideLowStockSuggestion: "Nascondi",
    noVisibleLowStockSuggestions: "Tutti i suggerimenti per scorte basse sono nascosti.",
    openInventory: "Apri inventario",
    openLowStockInventory: "Apri l'inventario con scorte basse",
    lowStockSuggestionsOptional:
      "Le scorte basse non implicano che tu debba ricomprare lo stesso filamento.",
    hiddenLowStockSuggestionsTitle: "Suggerimenti nascosti",
    restoreLowStockSuggestionAria: "Mostra nuovamente il suggerimento per {name}",
    restoreLowStockSuggestion: "Ripristina",
    atOrBelowThreshold: "Pari o sotto {count, number} g",
    materialLowStockThresholds: "Soglie per materiale",
    legacyLowStockFallback: "Valore di riserva di 200 g per host meno recenti",
    bambuLiveAttentionTitle: "Bambu Live richiede attenzione",
    bambuLiveAttentionBody:
      "{name} non sarà più Live finché non verifichi e approvi l’identità della stampante.",
    openBambuLiveSettings: "Apri impostazioni Live",
    onboardingInventoryBody:
      "Inizia con una bobina oppure importa un inventario o un backup esistente.",
    onboardingInventoryTitle: "Aggiungi o importa l’inventario",
    onboardingPrinterBody:
      "Aggiungi una stampante supportata. Bambu Live può essere attivato quando disponibile.",
    onboardingPrinterTitle: "Configura una stampante",
    onboardingCompanionBody:
      "Abilita l’accesso dal browser su una rete attendibile oppure associa questo computer a un host.",
    onboardingCompanionTitle: "Configura l’accesso dal browser",
    onboardingBackupBody:
      "Crea un backup completo quando la libreria è pronta.",
    onboardingEyebrow: "Per iniziare",
    onboardingTitle: "Completa la configurazione",
    onboardingDescription:
      "Segui i passaggi adatti alla tua configurazione. La stampante e l’accesso dal browser sono facoltativi.",
    onboardingProgress: "{completed} di {total} completati",
    onboardingDismiss: "Chiudi l’elenco",
    onboardingComplete: "Completato",
    onboardingOptional: "Facoltativo",
    onboardingPending: "Da fare",
    achievements: "Obiettivi di progresso",
    achievementsHint:
      "Obiettivi in ​​tempo reale basati sull'inventario corrente e sull'attività della stampante.",
    active: "Attivo",
    activePrinters: "Stampanti attive",
    activityEmptyHint:
      "Prestiti, lavori di stampa e altre attività monitorate verranno visualizzati qui.",
    activityHint:
      "I prestiti aperti e l'utilizzo recente della stampante vengono visualizzati qui per primi.",
    addRollsForHealth:
      "Aggiungi rulli per avviare il monitoraggio della salute.",
    amsLoaded: "slots caricato",
    amsOnline: "Slots in linea",
    assigned: "assegnate",
    backup: "Backup",
    backupText:
      "Esporta istantanee dell'inventario su JSON o CSV per l'archiviazione.",
    badgeActiveSpoolsPlaced: "rulli attivi posizionati",
    badgeJobLogging: "Registrazione dei lavori",
    badgeJobLoggingDesc:
      "Registra i lavori collegati alla stampante in modo che il consumo rimanga basato sull'utilizzo reale.",
    badgeJobsLogged: "lavori registrati",
    badgeLocationCoverage: "Copertura della posizione",
    badgeLocationCoverageDesc:
      "Mantieni ogni bobina attiva assegnata a uno scaffale, un prestito o una stampante slot.",
    badgeNoActiveSpools: "Nessun rullo attivo ancora.",
    badgeNoPrinterSlots: "Nessuna stampante slots ancora configurata.",
    badgeSlotReadiness: "Prontezza Slot",
    badgeSlotReadinessDesc:
      "Mantieni AMS/MMU slots pronto quando configurato; le stampanti monomateriale contano EXT.",
    badgeSlotsLoaded: "slots caricato",
    below20: "Sotto il 20%",
    below200: "Sotto i 200 g",
    borrowedInLowStock: "Preso in prestito in stock bassi",
    borrowedInOnHand: "Preso in prestito a portata di mano",
    checkHostConnection: "Controlla la connessione a",
    clientSnapshotActiveLoans: "Prestiti attivi",
    clientSnapshotCapturedAt: "Istantanea catturata",
    clientSnapshotCardHint:
      "Questo dispositivo è connesso come client. Per ora mostra il riepilogo host e mantiene i flussi di lavoro pesanti in scrittura sullo host.",
    clientSnapshotCardTitle: "Anteprima host di sola lettura",
    clientSnapshotHealthHint:
      "Questo client mostra solo il riepilogo host. Per il momento lo stato dettagliato dell'inventario rimane sullo host.",
    clientSnapshotHostOnline: "Host ha segnalato l'attività della stampante",
    clientSnapshotHostPrinters: "Sullo host",
    clientSnapshotLibraryId: "Identificativo della biblioteca",
    clientSnapshotNeedsAttention: "La libreria Host richiede attenzione",
    clientSnapshotSubtitle: "Istantanea host di sola lettura",
    clientSnapshotSynced: "Istantanea Host",
    clientSnapshotSyncedCached: "Istantanea host memorizzata nella cache",
    clientSnapshotSyncedLive: "Istantanea host dal vivo",
    companionCheck: "Controllo dell'app Web",
    companionLive: "Applicazione Web in esecuzione",
    companionOff: "Applicazione Web disattivata",
    configured: "configurate",
    connectedToHost: "Connesso a",
    consumption: "Consumo di filamenti",
    consumptionCaption: "Processi di stampa e sessioni Bambu Live registrati.",
    gramsPerDay: "{count} g/giorno",
    healthBalanceHint:
      "Guarda insieme le scorte in esaurimento, i prestiti, gli ordini e il slots caricato.",
    healthMonitor: "Monitorare il rifornimento",
    healthRestock: "Consigliato rifornimento",
    healthStable: "Fornitura stabile",
    hostCompanionOff: "Host disconnesso",
    hostFallbackName: "host",
    inUse: "in uso",
    inventoryHealth: "Stato dell'inventario",
    last30: "Ultimi 30 giorni",
    last12Months: "Ultimi 12 mesi",
    annualUsageUnavailable: "Aggiorna l'host per mostrare la cronologia degli ultimi 12 mesi.",
    loaned: "prestato",
    loanedTo: "Prestito a",
    lowest: "più basso",
    lowStock: "Scorte basse",
    lowStockShort: "scorte basse",
    monthlyUsage: "Utilizzo mensile",
    noActivePrinter: "Nessuna stampante attiva selezionata",
    noAlerts: "Nessun avviso",
    noBorrowedInStock: "Nessun titolo preso in prestito",
    noInventoryData: "Dati insufficienti",
    noPrintersConfigured: "Nessuna stampante configurata",
    noRecentActivity: "Nessuna attività recente ancora.",
    noUsageTrendYet: "Nessuna tendenza di utilizzo ancora",
    onOrder: "su ordinazione",
    openCompanionSettings: "Apri le impostazioni companion",
    ownedLowStock: "Possesso di scorte basse",
    ownedOnHand: "Di proprietà",
    ownershipSnapshot: "Istantanea della proprietà",
    ownershipSnapshotHint:
      "Tieni traccia delle azioni possedute e prese in prestito separatamente senza modificare i totali del titolo sopra.",
    ownershipSplitNote:
      "I totali dei titoli sopra riportati combinano ancora tutti i rulli fisici mentre le regole di riepilogo specifiche della proprietà continuano ad evolversi.",
    recentActivity: "Attività recente",
    subtitle:
      "Segui lo stato dell'inventario, l'utilizzo corrente e l'attività della stampante da un'unica panoramica.",
    synced: "Sincronizzato",
    syncedFromDb: "Sincronizzato dal DB locale",
    totalSpools: "Bobine totali",
    totalSpoolsSubtitle: "In tutte le località",
  },
  errors: {
    "savedLabelFileUnavailable": "Il file dell’etichetta salvato non è più disponibile o è stato modificato. Salvalo di nuovo prima di aprirlo.",
    "savedLabelFileOpenFailed": "Impossibile aprire il file dell’etichetta salvato. Aprilo da Download oppure salvalo di nuovo.",
    "inventoryBulkReactivationRequiresWeight": "Impostare il peso totale misurato sopra il peso della bobina vuota prima di riattivare.",
      hostUnavailable: "L’host non è disponibile. Le modifiche possono essere salvate solo dopo la riconnessione. Controlla l’host e la rete, poi aggiorna.",
      "inventoryWeightHostUnsupported": "Aggiorna l’Host prima di salvare il peso misurato di una bobina. Nessuna modifica è stata inviata.",
      "inventoryStatusHostUnsupported": "Aggiorna l’Host prima di cambiare lo stato di una bobina. Non è stata inviata alcuna modifica.",
    "printerSlotChanged": "La bobina in questo slot è cambiata. Riapri l’azione dello slot e conferma la bobina attuale.",
    "printerSlotHostUnsupported": "Aggiorna l’Host prima di modificare gli slot della stampante o il peso delle bobine al loro interno. Non è stata inviata alcuna modifica.",
    catalogSpoolBatchInvalid: "Il lotto non è stato salvato. Controlla i filamenti selezionati, il peso, il proprietario e la posizione. Usa al massimo 100 bobine.",
    catalogSpoolBatchConflict: "Questo ID lotto appartiene a un’altra richiesta o libreria. Controlla l’inventario prima di registrare un altro lotto.",
    catalogSpoolBatchHostUnsupported: "Aggiorna il Host per registrare i lotti in sicurezza. Non è stata inviata alcuna bobina.",
    catalogSpoolBatchStorageFailed: "Non è stato possibile salvare o leggere il record di recupero del lotto. La registrazione è sospesa per evitare bobine duplicate.",
    unavailable: "Questa funzione non è disponibile qui.",
    locationHasReferences:
      "La posizione è ancora associata a delle bobine. Spostale o archivia la posizione invece di eliminarla.",
    locationNameRequired: "Inserisci un nome per la posizione.",
    locationNameTooLong: "Il nome della posizione è troppo lungo.",
    locationNameConflict: "Esiste già una posizione con questo nome.",
    locationAlreadyArchived: "Questa posizione è già archiviata.",
    locationNotArchived: "Questa posizione non è archiviata.",
    locationArchived: "La posizione è archiviata e non può essere modificata.",
    locationMergeSameId: "Scegli due posizioni diverse da unire.",
    locationParentCycle: "Una posizione non può essere collocata sotto se stessa.",
    locationMergeDescendant:
      "Non puoi unire una posizione in una delle sue sottoposizioni.",
    locationSystemOwned: "Le posizioni gestite dal sistema non possono essere modificate qui.",
    locationHostUnsupported:
      "Aggiorna l'host della libreria prima di gestire le posizioni da questo client.",
    inventoryBulkInvalidExpectedCount: "Il conteggio previsto non è valido.",
    inventoryBulkEmptySelection: "Seleziona almeno una bobina.",
    inventoryBulkInvalidSelection: "Una o più bobine selezionate non sono valide.",
    inventoryBulkStaleReview:
      "La selezione è cambiata dopo la revisione. Riesamina l’operazione prima di applicarla.",
    inventoryBulkInvalidLocationTarget: "Scegli una posizione di destinazione valida.",
    inventoryBulkInvalidStatusTarget: "Scegli uno stato di destinazione valido.",
    inventoryBulkRemovedSpool: "Le bobine vuote o perse non possono essere modificate in blocco.",
    inventoryBulkPrinterSlotControlled:
      "Una bobina caricata è gestita dallo slot della stampante e non può essere spostata qui.",
    inventoryBulkActiveLoan:
      "Restituisci il prestito attivo prima di modificare in blocco questa bobina.",
    loanExpectedReturnInvalid: "Scegli una data di restituzione prevista valida.",
    loanMetadataUnsupported:
      "Aggiorna l'host della libreria prima di salvare contatto o data di restituzione prevista.",
    loanAlreadyActive: "Questa bobina ha già un prestito attivo.",
    loanAlreadyReturned: "Questo prestito è già stato restituito.",
    loanDirectionMismatch: "Questo prestito ha una direzione diversa da quella prevista.",
    borrowedInCannotLend: "Una bobina presa in prestito non può essere prestata ad altri.",
    inboundLoanRequired: "Questa bobina non ha un prestito in entrata attivo.",
    spoolCommonDetailsHostUnsupported:
      "Aggiorna l'host della libreria prima di modificare i dettagli condivisi da questo client.",
    purchaseMetadataHostUnsupported:
      "Aggiorna l'host della libreria prima di modificare i dettagli di acquisto da questo client.",
    wishlistReceiptLocationHostUnsupported: "Aggiorna l’host prima di ricevere bobine con una posizione di deposito.",
    wishlistReceiptLimit: "Ricevi al massimo 100 bobine alla volta.",
    wishlistReceiptPending: "La ricezione è in attesa di conferma. Riprova con la stessa quantità e gli stessi dati di acquisto.",
    wishlistReceiptCheckHost: "Controlla l’ordine sull’host prima di ricevere le bobine rimanenti.",
    wishlistReceiptReviewed: "Ho controllato l’ordine sull’host",
    purchasePriceInvalid: "Inserisci un prezzo di acquisto valido.",
    purchaseCurrencyInvalid: "Usa un codice valuta di tre lettere, per esempio EUR.",
    purchaseCurrencyRequired: "La valuta è obbligatoria quando è presente un prezzo.",
    purchasePriceRequired: "Il prezzo è obbligatorio quando è presente una valuta.",
    purchaseDateInvalid: "Inserisci una data di acquisto valida.",
    purchaseBatchCodeTooLong: "Il codice lotto è troppo lungo.",
    purchaseSupplierReferenceTooLong: "Il riferimento del fornitore è troppo lungo.",
    purchaseMetadataTypeInvalid: "I dettagli di acquisto contengono un valore non valido.",
    purchasePriceProtectionLockInvalid: "Il blocco del prezzo non è valido.",
    purchasePriceProtectionSourceInvalid: "La provenienza del blocco del prezzo non è valida.",
    filamentStandardsHostUnsupported:
      "Aggiorna l'host della libreria prima di gestire gli standard del filamento da questo client.",
    filamentStandardsRoleUnresolved:
      "Impossibile determinare il ruolo della libreria per gli standard del filamento.",
    libraryRoleLoadFailed: "Impossibile caricare il ruolo della libreria.",
    filamentStandardsHostManaged:
      "Gli standard del filamento sono gestiti sull'host della libreria.",
    filamentStandardsNotLoaded: "Carica gli standard del filamento prima di continuare.",
    filamentStandardsStaleReview:
      "I dati sono cambiati dopo la revisione. Rivedi l'aggiornamento prima di applicarlo.",
    filamentBatchGroupRequired: "Scegli un gruppo di prezzo del filamento.",
    filamentBatchEmptySelection: "Seleziona almeno una bobina da aggiornare.",
    filamentBatchInvalidSelection: "Una o più bobine selezionate non appartengono a questo gruppo.",
    filamentBatchInvalidHistoricalFill:
      "Le bobine storiche possono ricevere un prezzo solo singolarmente e solo se ne sono prive.",
    filamentStandardsCurrencyInvalid: "Inserisci un codice valuta valido di tre lettere.",
    filamentStandardsPriceInvalid: "Inserisci un prezzo standard valido.",
    filamentStandardsInvalid: "Le impostazioni standard del filamento non sono valide.",
    downloadsUnavailable: "La cartella Download non è disponibile.",
    exportInvalidPayload: "L'esportazione generata non è valida.",
    exportWriteFailed: "Impossibile salvare l'esportazione.",
    forbidden: "Questa azione non è consentita.",
    internal: "Qualcosa è andato storto. Riprova.",
    invalidRequest: "Impossibile completare la richiesta.",
    loadedSpoolEditBlocked:
      "Utilizzare le azioni stampante-slot per modificare una bobina caricata.",
    loanedSpoolEditBlocked:
      "Completa la restituzione del prestito attivo in uscita prima di modificare lo stato, la posizione o la proprietà di questa bobina.",
    notFound: "Il record richiesto non è stato trovato.",
    requestFailed: "Impossibile completare la richiesta.",
    spoolActiveLoan:
      "Restituisci il prestito attivo prima di rimuovere questa bobina.",
    spoolStatusEditLimited:
      "Le modifiche del browser sono limitate ai rulli disponibili, vuoti o persi.",
    unauthorized: "È richiesta l'autenticazione.",
  },
  inventory: {
    labelsAction: "Etichette",
    exportBambuPalette: "Esporta tavolozza colori in Bambu Studio",
    bambuPalettesSaved: "Le tavolozze sono state salvate in {path}. In Bambu Studio su macOS, scegli Colori → Tavolozze colori → … → Apri.",
    noPaletteColors: "Nessuna bobina disponibile ha una marca, un nome e un codice colore valido.",
    loansTab: "Prestiti in uscita e in entrata",
    "detailWeight": "Peso",
    "detailPlacementOwnership": "Posizione e proprietà",
    "detailIdentityLabel": "Identità ed etichetta",
    "detailMorePurchase": "Altri dettagli d’acquisto",
    "detailUsageHistory": "Consumo e cronologia",
    "detailUpdateWeight": "Aggiorna peso",
    "detailShowUsageHistory": "Mostra grafico e cronologia",
    "detailSaveTareFirst": "Salva il peso modificato della bobina vuota prima di aggiornare il peso totale misurato.",
    "detailAdvancedActions": "Azioni avanzate",
    "detailOpenPrinters": "Apri stampanti",

    "labelPreviewFailed": "Impossibile preparare l’anteprima dell’etichetta. Riprova.",
    "labelRetryPreview": "Riprova anteprima",
    "labelOpenSavedFile": "Apri file salvato",
    "labelOpeningSavedFile": "Apertura del file...",
    "labelPrintActualSize": "Stampa al 100% o in dimensioni reali, senza adattare alla pagina. Scegli lo stesso formato di etichetta o carta nelle impostazioni di stampa.",
    bambuBatchSaving: "Salvataggio di {count, plural, one {# bobina} other {# bobine}}...",
    bambuBatchUncertain: "Non è stato possibile confermare se questo lotto è stato salvato. Continua lo stesso lotto per verificarlo o completarlo senza creare duplicati.",
    bambuBatchRejected: "Questo lotto non è stato salvato. Controlla l’errore, quindi modifica il lotto.",
    bambuBatchComplete: "{count, plural, one {# bobina registrata} other {# bobine registrate}}.",
    bambuBatchContinue: "Continua lo stesso lotto",
    bambuBatchEdit: "Modifica lotto",
    bambuBatchNew: "Avvia nuovo lotto",
    bambuBatchRemaining: "{count, plural, one {# riga deve ancora essere controllata ed è stata conservata per il prossimo lotto.} other {# righe devono ancora essere controllate e sono state conservate per il prossimo lotto.}}",
    activeFilters: "attivo",
    addCurrentSelectionToWishlist:
      "Aggiungi la selezione corrente alla lista dei desideri",
    addDirectlyToStock: "Aggiungi direttamente allo stock",
    addedFromWishlist: "Aggiunto dalla lista dei desideri",
    addedToInventory: "Aggiunto all'inventario",
    openCreatedRoll: "Apri bobina",
    registerAnotherRoll: "Registra un'altra bobina",
    addFilament: "Aggiungi filamento",
    addFilamentSubtitle:
      "Aggiungi direttamente allo stock o mantieni la lista dei desideri → in ordine → flusso di lavoro dello stock.",
    addMovedPrefix: "Il flusso di aggiunta/ordine viene spostato in alto",
    addMovedSuffix: "scheda.",
    addSpool: "Aggiungi bobina all'inventario",
    addSpoolAction: "Aggiungi bobina",
    addToWishlist: "Aggiungi alla lista dei desideri / ordine",
    addToWishlistHelp:
      "Utilizza la selezione corrente per mantenere la lista dei desideri → in ordine → flusso di lavoro in stock.",
    adjustWeight: "Regolare il peso",
    assignAmsSlot: "Assegna alla stampante slot",
    assignBeforeUsage:
      "Assegna questa bobina a una stampante slot per registrare l'utilizzo.",
    assigned: "Assegnato",
    assignedSlotLabel: "Assegnato slot",
    assignmentManagedOnPrinters:
      "Il posizionamento del filamento e l'assegnazione di slot vengono gestiti nella pagina Stampanti.",
    availableToLoan: "Disponibile al prestito",
    bambuBatchAdded: "Aggiunto batch di codici Bambu",
    bambuBatchAddReady: "Aggiungi partite già pronte",
    bambuBatchAllReady: "Tutti i codici incollati sono pronti.",
    bambuBatchAmbiguous: "Scegli manualmente",
    bambuBatchAppendScan: "Aggiungi al batch",
    bambuBatchBorrowedOwnerRequired:
      "Inserisci da chi vengono presi in prestito i rulli prima di creare questo batch preso in prestito.",
    bambuBatchCameraAction: "Usa la webcam",
    bambuBatchCameraAdded: "Aggiunto",
    bambuBatchCameraAddedCodeValues: "Aggiunto {codes}.",
    bambuBatchCameraAddedMixedValues:
      "Aggiunto {codes}; Valore/i del codice a barre {reviewCount} da rivedere.",
    bambuBatchCameraAddedReviewValues: "Aggiunto per la revisione: {values}.",
    bambuBatchCameraAlreadyAdded:
      "Già aggiunto. Allontanare l'etichetta prima di eseguire la scansione di un'altra copia.",
    bambuBatchCameraBarcodeUnsupported:
      "Il rilevamento dei codici a barre in tempo reale non è disponibile qui. Utilizza l'importazione di immagini o digita invece il codice.",
    bambuBatchCameraDuplicate: "Già aggiunto",
    bambuBatchCameraError: "Impossibile avviare la fotocamera.",
    bambuBatchCameraErrorShort: "Errore della fotocamera",
    bambuBatchCameraIgnored: "Ignorato",
    bambuBatchCameraIgnoredQr:
      "Ignorata un'istruzione Bambu QR. Continua a mostrare l'etichetta del codice filamento.",
    bambuBatchCameraNoBarcodeYet:
      "Cornici di scansione; nessuna corrispondenza del codice a barre ancora. Avvicinarsi o allontanarsi finché le barre non diventano affilate.",
    bambuBatchCameraPermissionDenied:
      "Il permesso della telecamera è stato negato. Consenti l'accesso alla fotocamera e riprova.",
    bambuBatchCameraPreviewError:
      "Impossibile avviare l'anteprima della fotocamera.",
    bambuBatchCameraPreviewIdle:
      "Avvia la webcam per scansionare le etichette delle scatole Bambu.",
    bambuBatchCameraReadError:
      "La scansione della fotocamera si è interrotta dopo un errore di lettura.",
    bambuBatchCameraReadRetry:
      "La fotocamera è ancora attiva, ma il lettore ha saltato un fotogramma. Mantieni ferma l'etichetta.",
    bambuBatchCameraReview: "Revisione",
    bambuBatchCameraScanning: "Scansione",
    bambuBatchCameraShowLabel:
      "Tenere il codice del filamento o il codice a barre piatto nella guida, abbastanza lontano da mantenere le barre affilate.",
    bambuBatchCameraStarting: "Avvio della fotocamera",
    bambuBatchCameraStartingAction: "Avvio della fotocamera...",
    bambuBatchCameraStartingMessage: "Avvio della fotocamera...",
    bambuBatchCameraStop: "Arresta la webcam",
    bambuBatchCameraUnavailable: "Fotocamera non disponibile",
    bambuBatchCameraUnsupported:
      "L'accesso alla fotocamera non è disponibile qui. Utilizza l'importazione di immagini o digita invece il codice.",
    bambuBatchChooseMatch: "Scegli la riga del catalogo",
    bambuBatchHeaderAction: "Aggiunta in batch dalle scatole",
    bambuBatchHeaderActionShort: "Lotto",
    bambuBatchHelp:
      "Incolla uno o più codici a cinque cifre. Le corrispondenze pronte utilizzano i dettagli dello stock da Aggiungi filamento.",
    bambuBatchImageAction: "Aggiungi dall'immagine",
    bambuBatchImageAddedCodes:
      "Codice/i filamento/i {count} aggiunto/i al lotto.",
    bambuBatchImageAddedMixed:
      "Al lotto sono stati aggiunti i codici dei filamenti {codeCount} e i valori dei codici a barre {reviewCount} per la revisione.",
    bambuBatchImageAddedReview:
      "Valore/i del codice a barre {count} aggiunto/i per la revisione.",
    bambuBatchImageError: "Impossibile leggere quell'immagine.",
    bambuBatchImageIgnored:
      "Ignorati i valori dell'istruzione {count} Bambu QR.",
    bambuBatchImageNoBarcode:
      "Nell'immagine non è stato trovato alcun codice a barre.",
    bambuBatchImageScanning: "Lettura dell'immagine...",
    bambuBatchImageUnsupported:
      "Il rilevamento del codice a barre delle immagini non è disponibile qui. Incolla o digita invece il codice.",
    bambuBatchInputLabel: "Codici in questo lotto",
    bambuBatchModalEyebrow: "Scatole Bambu",
    bambuBatchModalSubtitle:
      "Aggiungi diverse bobine Bambu dalla scatola Codici Filamento senza spostare la normale ricerca nel catalogo fuori dalla vista.",
    bambuBatchModalTitle: "Aggiunta in batch dalle scatole",
    bambuBatchMoreRows: "Di più",
    bambuBatchNeedsReview: "revisione",
    bambuBatchNoCode: "Nessun codice",
    bambuBatchNoMatch: "Nessuna corrispondenza",
    bambuBatchNoneReady:
      "Nessuna riga è ancora pronta. Scegli corrispondenze ambigue o interrotte oppure rivedi manualmente i codici mancanti.",
    bambuBatchNoRowsYet:
      "I codici scansionati e digitati verranno visualizzati qui.",
    bambuBatchPartialReady:
      "Verranno aggiunte solo le righe già pronte; le righe di revisione vengono saltate.",
    bambuBatchPlaceholder: "53400\n53600\n65103",
    bambuBatchReady: "Pronto",
    bambuBatchReadyShort: "pronto",
    bambuBatchScanHelp:
      "Utilizza la webcam, l'importazione di immagini o digita un codice alla volta.",
    bambuBatchScanLabel: "Scansiona o digita un codice",
    bambuBatchScanPlaceholder: "Scansiona o digita un codice",
    bambuBatchScanTitle: "Scansiona o inserisci i codici",
    bambuBatchTitle: "Codici dei filamenti batch",
    bambuCodeBoxLabelHint: "Trova questo campo sull'etichetta della scatola.",
    bambuCodeBoxLabelTitle: "Etichetta della scatola",
    bambuCodeDiscontinuedOnly:
      "Solo le voci del catalogo Bambu fuori produzione utilizzano questo codice.",
    bambuCodeEnterExample:
      "Digita il codice nel campo di ricerca, ad esempio 53400.",
    bambuCodeHelp:
      "Utilizzare il codice a cinque cifre stampato come codice filamento sull'etichetta della scatola Bambu.",
    bambuCodeLabel: "Codice filamento",
    bambuCodeMoreMatches: "Di più",
    bambuCodeMultipleMatches:
      "Questo codice viene utilizzato da diverse voci del catalogo Bambu attive. Scegli la riga corretta.",
    bambuCodeNoMatch:
      "Nessuna voce del catalogo Bambu utilizza ancora questo codice filamento.",
    bambuCodeSingleMatch:
      "Una voce di catalogo Bambu attiva corrisponde ed è selezionata.",
    bambuCodeTryCatalogSearch:
      "Puoi comunque cercare per materiale, serie o nome del colore.",
    borrowedFrom: "Preso in prestito da",
    borrowedIn: "Ricevuta in prestito",
    borrowedInBatchRegistered: "Lotto preso in prestito registrato",
    borrowedInHelp:
      "Registra questa bobina come presa in prestito da qualcun altro. Può ancora essere utilizzato nelle stampanti, ma non apparirà nei candidati al prestito.",
    borrowedInNoteOptional: "Banconota presa in prestito (facoltativo)",
    borrowedInRegistered: "Bobina presa in prestito registrata",
    borrowedRolls: "Bobine in prestito",
    borrowerName: "Nome del mutuatario",
    catalogDetails: "Dettagli del catalogo",
    catalogManagedInSettings:
      "Gli aggiornamenti del catalogo e l'avanzamento dell'aggiornamento sono gestiti in Impostazioni → Catalogo filamenti.",
    catalogManagedInSettingsHelp:
      "Utilizza il catalogo locale qui sotto per aggiungere bobine direttamente allo stock, alla lista dei desideri o alle code degli ordini.",
    catalogMatchCount:
      "{count, plural, one {# corrispondenza} other {# corrispondenze}}",
    catalogMatchCountPlural: "{count} corrisponde",
    catalogMatchCountSingular: "Corrispondenza {count}",
    catalogRefreshFilter: "Aggiornamento e filtro del catalogo",
    catalogSelection: "Selezione del catalogo",
    changes: "Cambiamenti",
    chooseRollToLoan: "Scegli una bobina da prestare.",
    clientHostUnavailable:
      "Mancano i dettagli di connessione Host per questo dispositivo client.",
    clientLoanOutPairedHint:
      "Le bobine disponibili vengono caricate dallo host e lì viene creato il prestito.",
    clientLoanOutUnpairedHint:
      "Associa questo client desktop allo host prima di creare un prestito da questo dispositivo.",
    clientReadOnlyAction:
      "Questo dispositivo è connesso come client. Utilizzare host per le modifiche all'inventario.",
    clientReadOnlyBanner:
      "Questo dispositivo è collegato come client. Per il momento le modifiche all'inventario rimangono su host.",
    clientReadOnlyBannerPaired:
      "Questo dispositivo è connesso come client. Gli aggiornamenti dell'inventario vengono inviati allo host abbinato, mentre lo host rimane ancora l'autorità della biblioteca.",
    clientReadOnlyCached:
      "Host non è disponibile. Visualizzazione dell'ultima istantanea dell'inventario memorizzata nella cache.",
    clientReadOnlyHost: "Host",
    clientReadOnlyLive: "Visualizzazione dell'inventario host in tempo reale.",
    clientReadOnlyManage:
      "Questo dispositivo è connesso come client. Puoi rivedere la bobina qui e le azioni host accoppiate rimarranno limitate ed esplicite.",
    clientReadOnlyOffline:
      "Host non è disponibile e non è ancora disponibile alcuno snapshot dell'inventario memorizzato nella cache.",
    clientReadOnlyUpdated: "Aggiornato",
    clientTareWeightUpdated:
      "Peso bobina vuota aggiornato sulla libreria host.",
    clientWeightUpdated: "Peso aggiornato sulla libreria host.",
    clientWriteRequiresPairing:
      "Associa questo client desktop a host prima di eseguire azioni di sincronizzazione protette.",
    confirmDelete: "Fare di nuovo clic per confermare l'eliminazione",
    confirmDeleteAction: "Elimina dall'inventario attivo",
    confirmMarkEmptyAction: "Contrassegna la bobina come vuota",
    confirmPurge: "Fare di nuovo clic per confermare l'eliminazione permanente",
    confirmPurgeAction: "Spurgare la bobina in modo permanente",
    current: "attuale",
    currentStatus: "Stato attuale",
    discardUnsavedChanges:
      "Scartare le modifiche non salvate alla bobina? Le modifiche andranno perse.",
    dangerZone: "Zona pericolosa",
    dangerZoneHint:
      "Aprire solo quando è necessario svuotare, rimuovere o spurgare permanentemente questa bobina.",
    deleteConfirmHint:
      "La bobina scompare dall'inventario attivo, mentre la cronologia registrata viene conservata.",
    deleteConfirmTitle: "Eliminare questa bobina dall'inventario attivo?",
    deleteRoll: "Elimina la bobina dall'inventario attivo",
    discontinued: "Fuori produzione",
    editHomeLocation: "Posizione abituale",
    editLocation: "Modifica posizione",
    editOwnership: "Proprietà",
    emptySpoolWeight: "Peso bobina vuota (g)",
    emptySpoolWeightHelp:
      "Utilizzato per sottrarre la tara della bobina dal totale misurato in modo che il filamento rimanente rimanga accurato.",
    error: {
      add: "Impossibile aggiungere il filamento.",
      assignFirst: "Assegnare prima la bobina a una stampante slot.",
      bambuBatchEmpty:
        "Incolla almeno un codice filamento Bambu con una corrispondenza già pronta nel catalogo.",
      bambuBatchWrongMode:
        "Passa alla sorgente Bambu prima di creare un batch di codici filamento.",
      borrowedInNeedsOwner:
        "La registrazione di prestito richiede un nome da cui viene presa in prestito la bobina.",
      borrowerRequired: "Il nome del mutuatario è obbligatorio.",
      createBambuBatch:
        "Impossibile creare il batch di codici Bambu. Controlla l'unicità e i valori di QR.",
      createSpool:
        "Impossibile creare la bobina. Controlla l'unicità e i valori di QR.",
      deleteRoll: "Impossibile eliminare la bobina.",
      esunDetail: "Impossibile caricare i dettagli del prodotto eSUN.",
      esunLookup: "Ricerca eSUN non riuscita. Riprova.",
      esunQueryShort: "Digitare almeno 2 caratteri per la ricerca eSUN.",
      incomingWeightRequired:
        "Inserisci il peso della bobina in entrata prima di salvare le modifiche slot.",
      invalidHex:
        "Colore campione non valido. Utilizza #RRGGBB, multi(#RRGGBB,#RRGGBB) o gradiente(#RRGGBB,#RRGGBB).",
      invalidWeight: "Il valore del peso non è valido.",
      loadInventory: "Impossibile caricare l'inventario.",
      loadSpools: "Impossibile caricare le bobine di inventario.",
      loanAlreadyActive: "Questo mulinello ha già un prestito attivo.",
      loanBorrowedIn:
        "Le bobine prese in prestito non possono essere nuovamente prestate.",
      loanGrams: "I grammi del prestito devono essere pari a zero o superiori.",
      loanOut: "Impossibile prestare la bobina.",
      manualNeedsFields:
        "La creazione manuale richiede il nome e il colore del filamento.",
      markEmpty: "Impossibile contrassegnare la bobina come vuota.",
      masterFieldsRequired:
        "Per salvare i metadati sono necessari fornitore, materiale, nome del filamento e colore.",
      outgoingWeightRequired:
        "Immettere il peso della bobina in uscita prima di sostituire questo slot.",
      outgoingWeightRequiredForUnassign:
        "Immettere il peso della bobina in uscita prima di rimuovere la bobina da slot.",
      ownerNameRequired:
        "Le bobine prese in prestito necessitano di un nome del proprietario o della controparte.",
      printLabel: "Impossibile generare l'etichetta.",
      purgeRoll: "Impossibile eliminare la bobina.",
      recordUsage: "Impossibile registrare l'utilizzo della stampante.",
      refill: "Impossibile riattivare la bobina.",
      refillRequiresWeight:
        "Impostare il peso totale misurato sopra il peso della bobina vuota prima di riattivare.",
      requireAmsForInUse:
        "Scegliere una stampante slot prima di impostare ASSIGNED.",
      returnedGrams:
        "I grammi restituiti devono essere pari a zero o superiori.",
      returnLoan: "Impossibile restituire la bobina prestata.",
      saveRfid: "Impossibile salvare il tag RFID.",
      saveRollChanges: "Impossibile salvare le modifiche alla bobina.",
      selectBambuFirst: "Seleziona prima un filamento Bambu.",
      selectEsunFirst: "Esegui la ricerca eSUN e seleziona un prodotto.",
      stockFromWishlist:
        "Impossibile immagazzinare la bobina dall'articolo della lista dei desideri.",
      toggleLost: "Impossibile aggiornare lo stato perso.",
      unlockMetadataFirst:
        "Sblocca i metadati prima di modificare i dettagli del catalogo.",
      updateHomeLocation: "Impossibile salvare la posizione dell'abitazione.",
      updateLocation: "Impossibile aggiornare la posizione.",
      updateMetadata: "Impossibile aggiornare i metadati della bobina.",
      updateOwnership: "Impossibile aggiornare la proprietà della bobina.",
      updateTareWeight: "Impossibile aggiornare il peso della bobina vuota.",
      updateWeight: "Impossibile aggiornare il peso.",
      purchaseMetadataInvalid: "Controlla i dettagli di acquisto evidenziati.",
      loadInPrinter: "Questa bobina non può essere caricata in uno slot della stampante.",
      loadInPrinterStale:
        "Lo slot della stampante selezionato non è più disponibile. Aggiorna e scegli un altro slot.",
      expectedReturnInvalid: "Scegli una data di restituzione prevista valida.",
      expectedReturnPast: "La data di restituzione prevista non può essere anteriore a oggi.",
    },
    field: "Campo",
    fields: "campi",
    filters: "Filtri",
    hideAdvancedFilters: "Nascondi dettagli",
    historyEvent: {
      addedToLibrary: "Aggiunto alla libreria",
      addedToLibraryDetail: "Filamento è stato aggiunto alla libreria.",
      assignedToAms: "Assegnato alla stampante slot",
      borrowedInRegistered: "Preso in prestito in registrato",
      borrowedInReturned: "Preso in prestito e restituito",
      correction: "Correzione",
      deleted: "Eliminato",
      detailsUpdated: "Dettagli aggiornati",
      loanedOut: "Prestito",
      loanReturned: "Prestito restituito",
      locationUpdated: "Posizione aggiornata",
      printJobRecorded: "Utilizzo della stampa registrato",
      rfidSaved: "RFID salvato",
      rfidSavedDetail: "L'identità RFID è stata salvata dall'acquisizione AMS.",
      statusUpdated: "Stato aggiornato",
      usedUp: "Contrassegnato come vuoto",
      weightCorrected: "Peso corretto",
      weightUpdated: "Peso aggiornato",
      purchaseReceiptRecorded: "Ricezione dell’acquisto registrata",
      purchaseMetadataUpdated: "Dettagli di acquisto aggiornati",
      purchasePriceStandardApplied: "Prezzo di gruppo applicato",
      purchasePriceStandardAppliedDetail:
        "Il prezzo di gruppo salvato è stato applicato a questa bobina.",
      purchasePriceBatchLockUpdated: "Protezione del prezzo di gruppo modificata",
      purchasePriceBatchProtection: "Protezione del prezzo di gruppo",
      purchasePriceBatchLockUpdatedDetail:
        "La protezione del prezzo di gruppo è stata modificata per questa bobina.",
      locationMerged: "Posizioni unite",
      locationMergedDetail:
        "Questa bobina è stata spostata perché sono state unite due posizioni di stoccaggio.",
      purchaseReceiptRecordedDetail: "La ricezione dell’acquisto è stata registrata.",
      purchaseMetadataUpdatedDetail: "I dettagli di acquisto sono stati aggiornati.",
    },
    historyEventCount: "{count, plural, one {# evento} other {# eventi}}",
    historyEventCountMany: "eventi",
    historyEventCountOne: "evento",
    historyFilteredHint:
      "Le assegnazioni della stampante slot sono mostrate sopra in modo che questa cronologia rimanga focalizzata sull'attività della bobina.",
    homeLocationHintWhileAssigned:
      "Il posizionamento corrente viene gestito nella pagina Stampanti. La posizione iniziale è dove la bobina ritorna quando non è più caricata.",
    homeLocationLabel: "Posizione abituale",
    homeLocationOptional: "Posizione abituale (facoltativa)",
    homeLocationSaved: "Posizione casa salvata.",
    imported: "Importato",
    incomingWeight: "In arrivo g",
    initialWeight: "Peso iniziale (g)",
    inUseRequiresAms: "ASSIGNED richiede l'assegnazione a una stampante slot.",
    keepUnassignedOption: "No slot (mantieni non assegnato)",
    labelBuilderSubtitle:
      "Scegli una dimensione fisica, controlla l'anteprima e salva un PNG pronto per la stampa.",
    labelBuilderTitle: "Crea l'immagine dell'etichetta",
    labelCustomWidth: "Larghezza",
    labelCustomHeight: "Altezza",
    labelCustomSizeHint:
      "Orizzontale · larghezza 45–150 mm · altezza 24–80 mm · incrementi di 0,5 mm.",
    labelCustomSizeRangeError:
      "La larghezza deve essere compresa tra 45 e 150 mm e l'altezza tra 24 e 80 mm, con incrementi di 0,5 mm.",
    labelCustomSizeShapeError:
      "Usa il formato orizzontale: la larghezza deve superare l'altezza di almeno 20 mm ed essere almeno 1,6 volte l'altezza.",
    labelImageHint:
      "Il PNG viene visualizzato a 300 DPI per un dimensionamento fisico prevedibile.",
    labelPreview: "Anteprima dell'etichetta",
    labelPreviewUnavailable: "Anteprima dell'etichetta non disponibile",
    labelProfile: {
      compact: "Compatto",
      custom: "Personalizzata",
      expanded: "Espanso",
      "ptouch-24": "P-Touch 24 mm",
      standard: "Standard",
    },
    labelPtouchHint:
      "Progettato per nastri da 24 mm con QR a tutta altezza e testo leggibile.",
    labelRendering: "Etichetta di rendering...",
    labelSaved: "Etichetta PNG salvata in Download.",
    labelSaveDownloads: "Salva PNG nei download",
    labelSaving: "Salvataggio PNG...",
    labelSheetHint:
      "Hai bisogno di etichette per più bobine? Crea un foglio di etichette per l'inventario in Impostazioni → Generale.",
    labelSize: "Dimensioni dell'etichetta",
    lastAmsIdentitySeen: "Ultimo avvistamento AMS",
    lastAmsSightingLiveActivity: "Dal vivo slot",
    lastUpdated: "Ultimo aggiornamento",
    loading: "Caricamento bobine...",
    loadingHistory: "Caricamento cronologia...",
    loanCandidateCount: "{count, plural, one {# bobina} other {# bobine}}",
    loanCandidateMany: "bobine",
    loanCandidateOne: "bobina",
    loanCreated: "Prestito creato.",
    loanDetails: "Dettagli del prestito",
    loanDetailsHelp:
      "Confermare il mutuatario e il peso in uscita prima di salvare il prestito.",
    loanNoteOptional: "Nota di prestito (facoltativa)",
    loanOutRoll: "Presta bobina",
    loanSearchFilteredCount: "{visible} di {total} {unit}",
    loanSearchFilteredCountIcu:
      "{visible} di {total, plural, one {# bobina} other {# bobine}}",
    loanSearchLabel: "Cerca i rulli disponibili",
    loanSearchPlaceholder:
      "Cerca materiale, colore, fornitore, posizione o riferimento",
    loanSelectionHelp:
      "Scegli una bobina in stock, quindi conferma chi la prenderà e quanto uscirà.",
    loanTracking: "Monitoraggio del prestito",
    loanTrackingHint:
      "I resi e la pesatura al reso vengono gestiti dalla pagina Prestiti.",
    loanTrackingSubtitle:
      "Prestito di una bobina dall'inventario. I resi vengono gestiti dalla pagina Prestiti.",
    location: "Posizione",
    locationOptional: "Posizione (facoltativo)",
    locationSaved: "Posizione aggiornata.",
    lockMetadata: "Blocca i metadati",
    lostStatus: "Stato perduto",
    lowStockActiveBadge: "Filtro scorte basse attivo",
    lowStockOnly: "Scorte limitate (1-200 g)",
    manageInventory: "Gestire l'inventario",
    manualDetails: "Dettagli del manuale",
    manualDetailsHelp:
      "Utilizzalo quando manca un filamento dal catalogo del fornitore o desideri un inserimento completamente manuale.",
    markedFound: "bobina ripristinata in stock.",
    markedLost: "bobina contrassegnata come persa.",
    markEmpty: "Segna come esaurito (vuoto)",
    markEmptyConfirmHint:
      "Il peso rimanente verrà impostato su 0 g. Se la bobina è caricata in una stampante slot, verrà rimossa da quella slot.",
    markEmptyConfirmTitle: "Contrassegnare questa bobina come vuota?",
    markFound: "Segna come trovato (in stock)",
    markLost: "Segna come perso",
    material: "Materiale",
    materialGroup: "Materiale",
    maxAvailable: "Massimo disponibile",
    measuredTotalWeight: "Peso totale misurato (g)",
    metadataAppliesToFamily:
      "Le modifiche aggiornano la voce del catalogo dei filamenti condivisi per tutte le bobine di questa famiglia di filamenti.",
    moreRolls: "più bobine",
    noActiveLoans: "Nessun prestito attivo.",
    noCatalogMatches:
      "Nessuna voce del catalogo corrisponde ai filtri del fornitore corrente.",
    noHistory: "Nessun evento storico ancora.",
    noLoanableRolls: "Nessun rullo è attualmente disponibile per il prestito.",
    noLoanSearchResults:
      "Nessun rullo disponibile corrisponde alla tua ricerca.",
    noMatch: "Nessun rullo corrisponde ai filtri attuali.",
    noMatchHint:
      "Prova a modificare i filtri di ricerca, stato, materiale o proprietà.",
    noSelectionPreview:
      "Scegli una riga del catalogo o inserisci i dettagli manuali prima di salvare.",
    noVisibleHistory:
      "Nessuna cronologia delle bobine oltre alle assegnazioni della stampante slot.",
    out: "Fuori",
    outG: "Fuori g",
    outgoingWeight: "In uscita g",
    outgoingWeightPromptTitle: "Imposta il peso della bobina in uscita",
    ownedByUs: "Propria",
    ownedByUsDetail: "Di nostra proprietà",
    ownedOwnershipHelp:
      "I rulli di tua proprietà rimangono nel tuo inventario e possono essere prestati in seguito.",
    ownerContactOptional: "Contatto del proprietario (facoltativo)",
    ownerNameRequired: "Nome del proprietario (richiesto)",
    ownership: "Proprietà",
    ownershipAll: "Tutto",
    ownershipGroup: "Proprietà",
    ownershipNoteOptional: "Nota (facoltativa)",
    ownershipType: "Tipo di proprietà",
    ownershipUpdated: "proprietà della bobina aggiornata.",
    placement: "Posizionamento",
    printerUsage: "Utilizzo della stampante",
    printQr: "Crea etichetta QR",
    purgeConfirmHint:
      "Questa operazione non può essere annullata. La bobina e ogni evento storico registrato verranno eliminati.",
    purgeConfirmTitle:
      "Eliminare definitivamente questa bobina e tutta la cronologia?",
    purgeRoll: "Elimina bobina e tutta la cronologia in modo permanente",
    qrCode: "Codice QR",
    qrCompanionLinkLabel: "Collegamento Companion",
    qrCompanionUnavailable:
      "I link QR di Companion richiedono l'indirizzo locale stabile. Rendilo disponibile sull'host attivo prima di creare un'etichetta.",
    qrLabel: "QR",
    qrTarget: "Obiettivo QR",
    qrTargetCompanionHint:
      "Questo QR apre direttamente il browser companion finché lo URL di destinazione è ancora raggiungibile.",
    quickActions: "Azioni rapide",
    reactivated: "Riattivato",
    reference: "Riferimento",
    refill: "Ricarica/Riattiva la bobina",
    refilled: "mulinello riattivato e pronto all'uso.",
    refilledAuto: "bobina riattivata dal nuovo peso misurato.",
    registerBorrowedIn: "Registra la bobina presa in prestito",
    remaining: "Rimanente",
    remainingWeight: "Peso rimanente (g)",
    removeFromSlotOption: "slot vuoto (rimuovere dall'attuale slot)",
    replacingRoll: "Sostituzione",
    resetFilters: "Reimposta i filtri",
    returnToInventory: "Ritorna all'inventario",
    rfidActiveSource: "Sorgente attiva",
    rfidAmsBambuBits: "Punte AMS Bambu",
    rfidAmsExistBits: "AMS slot bit presenti",
    rfidAmsReadDone: "AMS lettura dei bit completati",
    rfidAmsSlotMissing: "Non fisicamente presente",
    rfidAmsSlotPresence: "Presenza slot selezionata",
    rfidAmsSlotPresent: "Fisicamente presente",
    rfidAmsStatus: "Stato AMS RFID",
    rfidBambuUnregistered: "RFID non ancora registrato",
    rfidBambuUnregisteredHint:
      "Le bobine Bambu possono essere collegate automaticamente caricando la bobina in AMS e salvando l'identità RFID osservata.",
    rfidButton: "RFID",
    rfidCapturedFields: "Campi slot catturati",
    rfidCapturedFieldsCollapsed: "Mostra i campi slot acquisiti",
    rfidCaptureFailed:
      "Impossibile aggiornare l'acquisizione RFID dalla stampante.",
    rfidCaptureNoPayload:
      "Nessun payload attivo è ancora disponibile per questa stampante. Attiva un aggiornamento AMS in Bambu Studio o attendi il successivo burst di stato.",
    rfidCaptureNoSlotData:
      "Per questa origine slot non sono ancora disponibili campi AMS specifici per slot.",
    rfidCaptureNothingToSave:
      "Nessuna identità RFID è ancora disponibile per la sorgente selezionata slot.",
    rfidCaptureStatus: "Cattura lo stato",
    rfidCaptureTitle: "Cattura RFID",
    rfidCaptureUnavailable:
      "Per questo slot non sono ancora arrivati ​​campi AMS specifici per slot.",
    rfidCaptureUsingLastKnown:
      "In attesa di nuovi dati AMS slot. I valori acquisiti in precedenza rimangono visibili fino all'arrivo di dati più recenti.",
    rfidCaptureWaiting:
      "In attesa di nuovi dati AMS slot. Mantenere questa finestra aperta mentre la stampante segnala gli aggiornamenti del vassoio.",
    rfidConnected: "Collegato",
    rfidCurrentTag: "Salvato RFID",
    rfidDisconnected: "Non connesso",
    rfidHintNeedsLive:
      "L'acquisizione RFID richiede una stampante con lo stato Live Bambu abilitato e almeno un AMS slot disponibile.",
    rfidHintReady:
      "Acquisisci i dati sull'identità AMS/RFID, rivedili e salva l'identità RFID osservata quando sembra corretta.",
    rfidIdentityCandidates: "Segnali di identità RFID",
    rfidIdentitySignals: "Segnali di identità RFID",
    rfidLastSeen: "Visto l'ultima volta",
    rfidLastSlotData: "Ultimi dati slot",
    rfidMatchExact: "Esatto",
    rfidMatchExactHint: "Il materiale e il campione HEX corrispondono.",
    rfidMatchPartial: "Parziale",
    rfidMatchPartialHint:
      "Il materiale corrisponde e il colore osservato è vicino al campione del catalogo.",
    rfidNoCaptureSource: "Nessun AMS slot live disponibile",
    rfidObservedColor: "Colore osservato",
    rfidObservedMaterial: "Filamento osservato",
    rfidObservedTag: "Osservato RFID",
    rfidPresetName: "Nome preimpostato/materiale",
    rfidPresetSignal: "Impostazioni del filamento preimpostate",
    rfidPrinterLive: "Stampante in funzione",
    rfidRegistered: "RFID registrato",
    "rfidRemove": "Rimuovi RFID salvato",
    "rfidRemoved": "RFID salvato rimosso da questa bobina.",
    "rfidRemoveHint": "Rimuove il collegamento RFID salvato. Bobina, peso e assegnazione allo slot vengono mantenuti.",
    "amsWeightAccept": "Accetta peso AMS",
    "amsWeightReview": "Controlla il peso: le stime AMS ripetute differiscono dal peso salvato.",
    rfidSaved: "Tag RFID salvato sulla bobina selezionata.",
    rfidSlotActive: "Attivo",
    rfidSlotEmpty: "Vuoto",
    rfidSlotIdentitySeen: "RFID visto",
    rfidSlotLive: "Vivere",
    rfidSlotLiveSeen: "Visto dal vivo",
    rfidSlotLoaded: "Caricato",
    rfidSourceSlot: "RFID sorgente slot",
    rfidTechnicalDetails: "Dettagli tecnici",
    rfidTechnicalDetailsHint:
      "Segnali di identità RFID grezzi, stato di acquisizione e campi slot acquisiti.",
    rfidUnsupportedVendor: "AMS RFID non disponibile",
    rfidUnsupportedVendorHint:
      "L'identità AMS RFID è attualmente esposta solo per i rulli Bambu. Tieni invece traccia di questa bobina con QR, peso, posizione e assegnazione della stampante.",
    rollHistory: "Cronologia bobina",
    rollHistoryCollapsed:
      "la cronologia dei rulli è compressa per impostazione predefinita. Espandilo per visualizzare gli eventi.",
    rollMetadata: "metadati della bobina",
    rolls: "bobine",
    rollSetup: "configurazione della bobina",
    saveMetadata: "Salva metadati",
    saveOwnership: "Salva la proprietà",
    saveRfid: "Salva RFID",
    saveRollChanges: "Salva le modifiche alla bobina",
    searchPlaceholder:
      "Cerca per materiale, colore, proprietario, posizione o QR",
    searchVendorCatalog: "Cerca materiale, filamento o colore {vendor}",
    selectedRoll: "Bobina selezionata",
    selectionPreview: "Anteprima della selezione",
    selectRollForHistory:
      "Seleziona una bobina per mostrare la cronologia del ciclo di vita.",
    selectRollForUsage:
      "Seleziona una bobina per mostrare l'andamento del peso.",
    selectRollPrompt:
      "Seleziona una bobina da una carta raggruppata per gestirla.",
    showAdvancedFilters: "Più filtri",
    showAllRolls: "Mostra tutto",
    showFewerRolls: "Mostra meno",
    showLessHistory: "Mostra meno",
    showMoreHistory: "Mostra di più",
    slot: "slot",
    slotAssignment: "Assegnazione Slot",
    slotWeightPromptTitle: "Imposta i pesi di modifica slot",
    spoolResult: "bobina",
    spoolResults: "bobine",
    status: "Stato",
    statusAssigned: "Assegnato",
    statusBorrowed: "Prestito",
    statusDeleted: "Eliminato",
    statusEmpty: "Vuoto",
    statusInStock: "In magazzino",
    statusInUse: "In uso",
    statusLost: "Perduto",
    statusMissing: "Mancante",
    stockDetails: "Dettagli di magazzino",
    stockEntry: "Inserimento in magazzino",
    stockEntryHelp:
      "Scegli un flusso del fornitore, scegli un filamento, quindi conferma i dettagli dello stock di seguito.",
    stockRollNow: "Aggiungi ora allo stock",
    subtitle: "Gestisci stock, prestiti e peso delle bobine in un unico posto.",
    swapWeightHint:
      "Durante lo scambio delle bobine, il peso in uscita registra l'utilizzo collegato alla stampante prima della riassegnazione. Il peso in entrata è facoltativo.",
    swatchColorCode: "Codice colore del campione",
    swatchColorPicker: "Selettore colore campione",
    tareWeightUpdated: "Aggiornato il peso della bobina vuota.",
    title: "Bobine",
    to: "A",
    total: "Totale",
    typeAll: "Tutto",
    unassigned: "Non assegnato",
    unknownCollection: "collezione sconosciuta",
    unlockMetadata: "Sblocca i metadati",
    updatingRoll: "Aggiornamento della bobina selezionata...",
    usageDiagram: "Diagramma di utilizzo",
    value: "Valore",
    vendorAll: "Tutto",
    vendorGroup: "Venditore",
    vendorSource: "Origine del venditore",
    viewCards: "Visualizzazione della scheda",
    viewGroup: "Visualizzazione",
    viewList: "Visualizzazione elenco",
    visualFixtureLoaded: "Dispositivo dei dettagli dell'inventario caricato.",
    weightLabel: "Peso attuale (g)",
    weightValue: "Valore del peso (g)",
    wishlistOrders: "Lista dei desideri e ordini",
    wishlistQueueHelp:
      "Conserva qui gli acquisti pianificati, spostali in ordine e poi immagazzinali quando arrivano.",
    wishlistWorkflow: "Flusso di lavoro della lista dei desideri",
    lowStockFilter: "Scorte basse",
    selectedRollActions: "Azioni per la bobina selezionata",
    nextStep: "Passaggio successivo",
    loanOutAction: "Presta",
    loadInPrinter: "Carica nella stampante",
    loadInPrinterHint:
      "La bobina selezionata è pronta. Scegli solo lo slot della stampante; non serve cercare un’altra bobina.",
    noAvailablePrinterSlots: "Non sono disponibili slot vuoti nelle stampanti.",
    loadedInPrinter: "Bobina caricata in {slot}.",
    printLabelAction: "Stampa etichetta",
    unsavedChanges: "Sono presenti modifiche non salvate.",
    allChangesSaved: "Tutte le modifiche sono state salvate.",
    rollChangesSaved: "Modifiche alla bobina salvate.",
    locationsTitle: "Posizioni",
    locationManagementTitle: "Gestisci posizioni",
    locationsHelp:
      "Gestisci le posizioni di stoccaggio. Le posizioni di stampanti e prestiti vengono gestite automaticamente e non compaiono in questo elenco.",
    locationCount: "{count, plural, one {# posizione} other {# posizioni}}",
    locationActiveCount:
      "{count, plural, one {# posizione attiva} other {# posizioni attive}}",
    locationActiveTitle: "Posizioni di stoccaggio attive",
    locationPreviousTitle: "Posizioni precedenti",
    locationArchiveHelp:
      "Le posizioni archiviate scompaiono dalle nuove scelte. Le bobine collegate mantengono lo stesso ID posizione e il ripristino rende nuovamente disponibile proprio quella posizione.",
    locationUsageCount:
      "{count, plural, =0 {Nessuna bobina collegata} one {# bobina collegata} other {# bobine collegate}}",
    locationReferenceCount:
      "{count, plural, =0 {Nessun collegamento salvato} one {# collegamento salvato} other {# collegamenti salvati}}",
    locationsLegacyHost:
      "Questo host è precedente agli oggetti posizione. I nomi di posizionamento esistenti restano visibili, ma aggiorna l’host prima di modificare le posizioni.",
    locationsOffline:
      "Sono mostrati i dati di posizione salvati. Riconnettiti all’host prima di modificare le posizioni.",
    locationsHostManaged: "Associa questo client all’host per gestire le posizioni della libreria.",
    locationCreate: "Crea posizione",
    locationNamePlaceholder: "Esempio: Contenitore di essiccazione 2",
    locationChoose: "Scegli posizione",
    locationRename: "Rinomina posizione",
    locationRenameNamed: "Rinomina {name}",
    locationArchiveNamed: "Archivia {name}",
    locationDeleteNamed: "Elimina definitivamente {name}",
    locationDeleteAction: "Elimina",
    locationRestoreNamed: "Ripristina {name}",
    locationRestoreNameConflict:
      "Rinomina prima del ripristino: una posizione attiva usa già questo nome.",
    locationNewName: "Nuovo nome",
    locationArchiveConfirmTitle: "Archiviare {name}?",
    locationArchiveConfirmDetail:
      "{count, plural, =0 {Nessun collegamento salvato punta a questa posizione} one {# collegamento salvato continua a puntare a questa posizione} other {# collegamenti salvati continuano a puntare a questa posizione}}. La posizione scompare dalle nuove scelte, ma potrà essere ripristinata in seguito.",
    locationArchiveLegacyConfirmDetail:
      "{count, plural, =0 {Nessuna bobina visibile è collegata} one {# bobina visibile resta collegata} other {# bobine visibili restano collegate}}. Questo host non può segnalare posizioni abituali nascoste o collegamenti secondari. La posizione scompare dalle nuove scelte, ma potrà essere ripristinata in seguito.",
    locationArchiveConfirm: "Archivia posizione",
    locationDeleteConfirmTitle: "Eliminare definitivamente {name}?",
    locationDeleteConfirmDetail:
      "Questa posizione non ha bobine o posizioni secondarie collegate e può essere eliminata. L’operazione non può essere annullata. Gli eventi della cronologia vengono conservati.",
    locationDeleteConfirm: "Elimina posizione definitivamente",
    locationMerge: "Unisci posizioni",
    locationMergeAdvanced: "Avanzate: unisci posizioni",
    locationMergeHelp:
      "Tutti i riferimenti attuali, abituali e secondari vengono spostati nella destinazione. La posizione di origine viene archiviata e ogni bobina interessata riceve un evento nella cronologia.",
    locationMergeSource: "Posizione di origine",
    locationMergeTarget: "Posizione di destinazione",
    locationMergeAction: "Unisci e archivia l’origine",
    locationReviewMerge: "Rivedi unione",
    locationMergeConfirmTitle: "Unire {source} in {target}?",
    locationMergeConfirmDetail:
      "Ogni riferimento attuale, abituale e secondario viene spostato nella destinazione e la posizione di origine viene archiviata. L’operazione non può essere annullata automaticamente.",
    locationMergeConfirm: "Conferma unione e archiviazione",
    locationType: "Tipo",
    locationSystemOwned: "Di sistema",
    locationGeneric: "Stoccaggio",
    locationSystemProtected: "Gestita dal flusso di lavoro della stampante o del prestito",
    locationsEmpty:
      "Non ci sono ancora posizioni salvate. Creane una qui sopra oppure digita una nuova posizione durante la registrazione di una bobina.",
    locationCreated: "Posizione creata.",
    locationRenamed: "Posizione rinominata.",
    locationArchived: "Posizione archiviata.",
    locationDeleted: "Posizione eliminata.",
    locationRestored: "Posizione ripristinata.",
    locationsMerged: "Posizioni unite.",
    labelSheetAllAction: "Crea foglio di etichette per tutto l’inventario",
    bulkActionsTitle: "Azioni multiple",
    bulkSelectionModeStart: "Seleziona più bobine",
    bulkSelectionModeDone: "Termina selezione",
    bulkSelectionHint:
      "Seleziona le bobine da spostare, di cui cambiare lo stato, per cui creare etichette o da esportare.",
    bulkCreateLabels:
      "{count, plural, one {Crea un foglio di etichette per # bobina selezionata} other {Crea un foglio di etichette per # bobine selezionate}}",
    bulkMoveAction: "Sposta",
    bulkStatusAction: "Cambia stato",
    bulkMoveTitle: "Sposta le bobine selezionate",
    bulkStatusTitle: "Cambia lo stato selezionato",
    bulkNoSelection: "Nessuna bobina selezionata",
    bulkSelectedCount:
      "{count, plural, one {# bobina selezionata} other {# bobine selezionate}}",
    bulkSelectedAcrossFilters: "{selected} selezionate in totale · {visible} in questa vista",
    bulkSelectVisible:
      "{count, plural, one {Seleziona # bobina visibile} other {Seleziona # bobine visibili}}",
    bulkSelectSpool: "Seleziona {reference}",
    bulkClearSelection: "Cancella selezione",
    bulkReviewMove: "Rivedi spostamento",
    bulkReviewStatus: "Rivedi modifica dello stato",
    bulkReviewTitle: "Rivedi: {action}",
    bulkReviewSelected: "{count} selezionate",
    bulkAffected: "Interessate",
    bulkAffectedCount: "{count} interessate",
    bulkUnchanged: "Invariate",
    bulkUnchangedCount: "{count} invariate",
    bulkTarget: "Destinazione",
    bulkReviewTarget: "Destinazione di {action}: {target}",
    bulkReviewChanged:
      "La selezione o i dati delle bobine sono cambiati. Rivedi nuovamente l’azione.",
    bulkAtomicWarning:
      "Tutte le modifiche selezionate vengono salvate insieme. Se una non riesce, non viene salvato nulla.",
    bulkConfirmAction: "Conferma {action} per {count}",
    bulkActiveLoanBlocked:
      "{count, plural, one {# bobina interessata ha} other {# bobine interessate hanno}} un prestito attivo. Restituiscilo prima di modificare la posizione o lo stato.",
    bulkPrinterSlotBlocked:
      "{count, plural, one {# bobina interessata è} other {# bobine interessate sono}} caricata in una stampante. Usa invece le azioni dello slot della stampante.",
    bulkRemovedBlocked:
      "{count, plural, one {# bobina interessata è stata rimossa} other {# bobine interessate sono state rimosse}}. Ripristinale prima di usare le azioni multiple.",
    bulkNoChanges: "L’azione selezionata non modificherebbe alcuna bobina.",
    bulkInvalidStatus: "Scegli IN_STOCK, EMPTY o LOST come stato di destinazione.",
    bulkInvalidLocation: "Scegli una posizione di stoccaggio attiva.",
    bulkStaleSelection:
      "Le bobine selezionate sono cambiate. Aggiorna e rivedi nuovamente l’azione.",
    bulkLegacyHostUnsupported:
      "L’host connesso non supporta le azioni multiple atomiche sull’inventario. Aggiorna l’host e riprova.",
    bulkMutationDone:
      "Bobine aggiornate: {count}.",
    bulkMutationFailed:
      "L’azione multipla non è riuscita. Non sono state scritte modifiche parziali.",
    bulkReceiptMismatch:
      "L’host ha restituito un risultato inatteso per l’azione multipla. Aggiorna l’inventario prima di riprovare.",
    bulkExportDone:
      "Esportate {count, plural, one {# bobina selezionata} other {# bobine selezionate}} in formato {format}.",
    bulkExportFailed:
      "Impossibile esportare le bobine selezionate. Aggiorna e riprova.",
    purchaseMetadataTitle: "Dettagli di acquisto",
    purchaseMetadataApplies:
      "{count, plural, one {Questi dettagli vengono salvati su questa bobina.} other {Questi dettagli vengono salvati su ciascuna delle # bobine ricevute.}}",
    purchasePricePerRoll: "Prezzo per bobina",
    purchasePricePerRollHint:
      "Inserisci il prezzo unitario di una bobina, non il totale dell’ordine.",
    protectIndividualPriceFromGroupUpdates:
      "Proteggi il prezzo individuale dagli aggiornamenti di gruppo",
    protectIndividualPriceFromGroupUpdatesHint:
      "Le modifiche manuali del prezzo per questa bobina restano possibili. Gli standard del filamento la ignoreranno durante gli aggiornamenti di gruppo.",
    purchaseCurrency: "Valuta",
    purchaseCurrencyHint: "Usa un codice di tre lettere, come NOK o EUR.",
    purchaseDate: "Data di acquisto",
    purchaseBatchCode: "Codice lotto",
    purchaseSupplierReference: "Riferimento del fornitore",
    purchasePriceInvalid: "Inserisci un prezzo numerico finito.",
    purchasePriceNegative: "Il prezzo non può essere negativo.",
    purchaseCurrencyRequired: "La valuta è obbligatoria quando cambia il prezzo.",
    purchaseCurrencyInvalid: "Usa un codice valuta di tre lettere.",
    purchaseCurrencyWithoutPrice: "Inserisci un prezzo oppure cancella la valuta.",
    purchaseDateInvalid: "Inserisci una data di calendario valida.",
    purchaseBatchCodeTooLong: "Il codice lotto è troppo lungo.",
    purchaseSupplierReferenceTooLong: "Il riferimento del fornitore è troppo lungo.",
    borrowerContactOptional: "Informazioni di contatto (facoltative)",
    borrowerContactPlaceholder: "Telefono, e-mail o nome utente",
    expectedReturnDateOptional: "Data di restituzione prevista (facoltativa)",
    labelSheetInventoryHint:
      "Servono etichette per più bobine? Scegli “Seleziona più bobine” nell’Inventario oppure crea un foglio di etichette per tutto l’inventario dall’intestazione.",
    workspace: "Spazio di lavoro",
  },
  loans: {
    person: "Persona",
    activeBorrowedIn: "Ricevute attive",
    activeLoans: "Prestiti attivi",
    activeRecords: "Record attivi",
    back: "Indietro",
    borrowedGrams: "Preso in prestito",
    borrowedInAt: "Ricevuta il",
    borrower: "Mutuatario",
    clientHostUnavailable:
      "Mancano i dettagli di connessione Host per questo dispositivo client.",
    clientReadOnlyAction:
      "Questo dispositivo è connesso come client. Utilizzare host per le modifiche del prestito.",
    clientReadOnlyBanner:
      "Questo dispositivo è collegato come client. Per ora le modifiche al prestito rimangono sullo host.",
    clientReadOnlyBannerPaired:
      "Questo dispositivo è connesso come client. I resi e le restituzioni possono essere inviati allo host, mentre la creazione di nuovi prestiti rimane lì.",
    clientReadOnlyCached:
      "Host non è disponibile. Mostra l'ultima istantanea del prestito memorizzata nella cache.",
    clientReadOnlyHost: "Host",
    clientReadOnlyLive: "Visualizzazione dei prestiti host in tempo reale.",
    clientReadOnlyOffline:
      "Host non è disponibile e non è ancora disponibile alcuno snapshot del prestito memorizzato nella cache.",
    clientReadOnlyUpdated: "Aggiornato",
    clientWriteRequiresPairing:
      "Associa questo client desktop a host prima di eseguire azioni di prestito protetto.",
    confirmHandBackAction: "Conferma restituzione",
    confirmReturnAction: "Conferma il reso",
    consumed: "Consumato",
    csvExported: "CSV dei prestiti esportato.",
    desktopOnly:
      "Il monitoraggio del prestito è disponibile nella build dell'app desktop.",
    direction: "Direzione",
    directionInbound: "Ricevute in prestito",
    directionOutbound: "Prestate",
    error: {
      export: "Impossibile esportare prestiti CSV.",
      handBack: "Impossibile restituire la bobina presa in prestito.",
      invalidReturned:
        "I grammi restituiti devono essere pari a zero o superiori.",
      load: "Impossibile caricare i dati del prestito.",
      return: "Impossibile restituire il prestito.",
    },
    estimatedUsedGrams: "Utilizzo stimato",
    exportCsv: "Esporta prestiti (CSV)",
    handBackAction: "Restituisci",
    handBackDialogHint:
      "Restituirlo rimuoverà la bobina presa in prestito dall'inventario attivo ma manterrà la cronologia del prestito.",
    handBackDialogSubtitle:
      "Pesalo nuovamente, aggiungi una nota se necessario, quindi rimuovilo dall'inventario attivo.",
    handBackDialogTitle: "Restituisci la bobina ricevuta in prestito",
    handBackDialogWeightLabel: "Peso totale restituito incl. bobina (g)",
    handedBack: "Restituito",
    handedBackAt: "Restituito",
    handedBackFilamentGrams: "Restituito",
    history: "Cronologia prestiti",
    historyHint:
      "Registra qui la restituzione al cliente o al proprietario. I record completati restano disponibili per la consultazione.",
    in: "Entrata",
    lent: "Prestata il",
    loading: "Caricamento prestiti...",
    loanedGrams: "Prestito",
    markedHandedBackTo:
      "Bobina contrassegnata come presa in prestito come restituita a",
    markedReturnedFor: "Prestito contrassegnato come restituito",
    noMatch: "Nessun prestito corrisponde al filtro attuale.",
    noUsageByPerson: "Nessun dato personale sull'utilizzo ancora.",
    out: "Uscita",
    resultCount: "{count, plural, one {# prestito} other {# prestiti}}",
    resultCountMany: "prestiti",
    resultCountOne: "prestito",
    returnAction: "Restituisci",
    returnDialogSubtitle: "Ripesalo e aggiungi una nota se necessario.",
    returnDialogTitle: "Restituire la bobina prestata",
    returnDialogWeightLabel: "Peso totale restituito incl. bobina (g)",
    returned: "Restituito",
    returnedFilamentGrams: "Restituito",
    returnedG: "Restituito g",
    returnedGrams: "Grammi restituiti",
    returnedLoans: "Prestiti restituiti",
    returnedRecords: "Registri restituiti",
    returnNoteOptional: "Nota di reso (facoltativa)",
    returnSummaryLabel: "Riepilogo del reso",
    searchPlaceholder: "Cerca ID persona/materiale/bobina",
    spool: "bobina",
    spoolId: "ID della bobina",
    startWeight: "Inizio",
    subtitle:
      "Tieni traccia dei prestiti attivi, delle bobine prese in prestito e dei resi in un unico posto.",
    totalConsumed: "Totale consumato",
    usageByPerson: "Utilizzo da parte di persona",
    contact: "Contatto",
    expectedReturn: "Restituzione prevista",
    dueToday: "Scade oggi",
    overdue: "In ritardo",
    usageHint:
      "Scopri chi ha attualmente prestiti in uscita attivi e quanto materiale ha utilizzato ciascuna persona.",
  },
  nav: {
    dashboard: "Dashboard",
    inventory: "Inventario",
    loans: "Prestiti",
    printers: "Stampanti",
    settings: "Impostazioni",
    statistics: "Statistiche",
  },
  printers: {
      replaceRoll: "Cambia bobina",
      selectRoll: "Scegli bobina",
      linkObserved: "Collega bobina rilevata",
      startedCandidatesFirst: "A parità di corrispondenza, le bobine parzialmente usate precedono quelle piene. Conferma la bobina prima di collegarla.",

    addBorrowedCatalogRollAndSaveRfid:
      "Aggiungi preso in prestito + salva RFID",
    addCatalogRollAndSaveRfid: "Aggiungi + salva RFID",
    amsSlot: "Slot AMS",
    applyRollChange: "Applicare il cambio bobina",
    availableRollsForSlot: "Bobine disponibili per",
    channel: "Canale",
    chooseRollForSlot: "Scegli la bobina per slot",
    clearSlotOptionHint: "Rimuovere la bobina corrente da questo slot",
    clientHostUnavailable:
      "Mancano i dettagli di connessione Host per questo dispositivo client.",
    clientReadOnlyAction:
      "Questo dispositivo è connesso come client. Utilizzare host per le modifiche alla stampante.",
    clientReadOnlyBanner:
      "Questo dispositivo è collegato come client. Per il momento le modifiche all'assegnazione della stampante rimangono su host.",
    clientReadOnlyBannerPaired:
      "Questo dispositivo è connesso come client. Le modifiche all'assegnazione di Slot possono essere inviate a host, mentre la configurazione della stampante rimane lì.",
    clientReadOnlyCached:
      "Host non è disponibile. Mostra l'ultima istantanea della stampante memorizzata nella cache.",
    clientReadOnlyHost: "Host",
    clientReadOnlyOffline:
      "Host non è disponibile e non è ancora disponibile alcuna istantanea della stampante memorizzata nella cache.",
    clientReadOnlyUpdated: "Aggiornato",
    clientWriteRequiresPairing:
      "Associare questo client desktop con host prima di eseguire azioni della stampante protetta.",
    configuredPrinters: "Stampanti configurate",
    currentRoll: "Bobina attuale",
    desktopOnly:
      "La panoramica della stampante è disponibile nella build dell'app desktop.",
    emptySlot: "slot vuoto",
    error: {
      candidateAlreadyHasRfid:
        "In questa bobina di inventario è già salvata un'identità RFID.",
      candidateUnavailableForRfid:
        "Aggiorna i dati della stampante; questa bobina non è più disponibile come candidato Bambu RFID dal vivo.",
      createFromCatalogRequiresEmptySlot:
        "Cancella o scambia la bobina corrente attraverso il normale flusso slot prima di creare una nuova bobina del catalogo qui.",
      invalidUsage: "I grammi di utilizzo devono essere maggiori di zero.",
      liveRfidChangedBeforeSave:
        "L'identità live AMS è cambiata prima del salvataggio. Riapri l'azione slot e conferma la bobina corrente.",
      liveSlotUnloadedBeforeSave:
        "AMS non segnala più una bobina carica in questo slot. Aggiorna e conferma la bobina corrente prima di salvare RFID.",
      load: "Impossibile caricare la panoramica della stampante.",
      outgoingWeightRequired:
        "Immettere il peso della bobina in uscita prima di scambiare le bobine.",
      recordUsage: "Impossibile registrare l'utilizzo della stampa.",
      selectCandidateBeforeRfid:
        "Selezionare prima questa bobina nello slot, in modo che l'eventuale peso della bobina in uscita venga gestito prima di salvare RFID.",
      selectRollBeforeWeight:
        "Selezionare una bobina target prima di aggiornare il peso.",
      updateSlot: "Impossibile aggiornare la stampante slot.",
      amsWeightEstimateChanged:
        "La stima AMS o la corrispondenza esatta della bobina è cambiata. Riapri Aggiorna peso e riprova.",
    },
    extSlot: "EST Slot",
    failed: "Falliti",
    grams: "grammi",
    hideSlots: "Nascondi slot",
    incomingWeight: "Pesata in entrata (g, opzionale)",
    incomingWeightPromptLabel: "Peso misurato (g)",
    amsWeightEstimateHint:
      "AMS riporta questa stima per la bobina con corrispondenza RFID esatta. È una stima, non una misurazione su bilancia.",
    amsCalculatedTotal: "Totale calcolato con bobina",
    useAmsWeightEstimate: "Usa stima AMS",
    amsWeightAccepted: "Peso aggiornato dalla stima AMS corrente.",
    incomingWeightPromptTitle: "Imposta il peso della bobina in entrata",
    jobOptional: "Nome del lavoro (facoltativo)",
    jobs: "Lavori",
    lastKnownLive: "Ultimo aggiornamento in tempo reale",
    liveCandidateCount:
      "Le bobine di inventario {count} corrispondono al segnale materiale/colore in tempo reale.",
    liveCandidateCurrent: "attuale",
    liveCandidateCurrentMatches:
      "L'assegnazione attuale corrisponde al segnale materiale/colore dal vivo.",
    liveCandidateHasRfid: "RFID salvato",
    liveCandidateMore: "Esistono più candidati nell'inventario.",
    liveCandidateSelectBeforeRfid: "seleziona prima",
    liveCandidateSingle:
      "Una bobina di inventario corrisponde al segnale materiale/colore dal vivo.",
    liveCandidateSummary:
      "{count, plural, one {Una bobina dell'inventario corrisponde al segnale live di materiale/colore.} other {# bobine dell'inventario corrispondono al segnale live di materiale/colore.}}",
    liveCandidateUnavailable: "non disponibile",
    liveCatalogCandidateCount:
      "{count} voci del catalogo Bambu sembrano corrispondere a questa bobina live.",
    liveCatalogCandidateMore:
      "Sono disponibili altri candidati al catalogo Bambu.",
    liveCatalogCandidateSingle:
      "Il catalogo Bambu ha una probabile corrispondenza. Aggiungilo qui per salvare il RFID live.",
    liveCatalogCandidateSummary:
      "{count, plural, one {Il catalogo Bambu contiene una probabile corrispondenza. Aggiungila qui per salvare l'RFID live.} other {# voci del catalogo Bambu sembrano corrispondere a questa bobina live.}}",
    liveCatalogCreatedAndAssigned:
      "{label} è stato aggiunto, RFID è stato salvato e la bobina è stata assegnata a questo slot.",
    liveCatalogRequiresEmptySlot: "cancellare prima slot",
    liveCatalogRequiresLoadedSlot: "caricare prima la bobina",
    liveCatalogRequiresRfid: "attendere RFID",
    liveConnectionConnected: "Connesso in diretta",
    liveConnectionIdle: "Live · inattiva",
    liveConnectionWaiting: "Vivere l'attesa",
    liveHumidityDry: "Asciutto",
    liveHumidityMiddle: "Metà",
    liveHumidityWet: "Bagnato",
    liveRfid: "Dal vivo RFID",
    liveRfidCandidateCount:
      "I rulli di inventario {count} assomigliano a questo rullo Bambu dal vivo.",
    liveRfidCandidateCurrentMatches:
      "L'assegnazione attuale assomiglia a questa bobina Bambu dal vivo. Salva RFID per vincolarlo in modo permanente.",
    liveRfidCandidateSelectCorrect:
      "Seleziona la bobina corretta prima di salvare RFID.",
    liveRfidCandidateSelectFirst:
      "Una bobina dell'inventario assomiglia a questa bobina Bambu dal vivo. Selezionalo prima di salvare RFID.",
    liveRfidCandidateSelectionSummary:
      "{count, plural, one {Una bobina dell'inventario sembra essere questa bobina Bambu live. Selezionala prima di salvare l'RFID.} other {# bobine dell'inventario sembrano essere questa bobina Bambu live. Seleziona la bobina corretta prima di salvare l'RFID.}}",
    liveRfidCandidateSingle:
      "Una bobina dell'inventario assomiglia a questa bobina Bambu dal vivo. Salva RFID per vincolarlo in modo permanente.",
    liveRfidCandidateSummary:
      "{count, plural, one {Una bobina dell'inventario sembra essere questa bobina Bambu live. Salva l'RFID per associarla definitivamente.} other {# bobine dell'inventario sembrano essere questa bobina Bambu live.}}",
    liveRfidRegisteredAndAssigned:
      "RFID salvato e la bobina suggerita è stata assegnata a questo slot.",
    liveTelemetryActive: "Attivo",
    liveTelemetryAmsHumidity: "AMS umidità",
    liveTelemetryAmsHumidityShort: "AMS",
    liveTelemetryBed: "Piano",
    liveTelemetryIdle: "Oziare",
    liveTelemetryNozzle: "Ugello",
    liveTelemetryPaused: "In pausa",
    liveTelemetryPreparing: "Preparazione",
    liveTelemetryPrinting: "Stampa",
    jobFile: "File G-code",
    suggestedRolls: "Bobine suggerite",
    otherRolls: "Altre bobine",
    plannedFilament: "Filamento previsto",
    jobPlate: "Piatto di stampa",
    jobLayer: "Strato",
    jobTotalLayers: "Strati totali",
    liveTelemetryState: "Stato della stampante",
    loadedSlots: "Caricato slots",
    logUse: "Registra l'utilizzo",
    manualAssignment: "Manuale",
    noAms: "Nessun AMS",
    noMmu: "Nessun MMU3",
    noMultiMaterial: "Nessun multimateriale",
    noPendingChanges: "Nessuna modifica slot in sospeso.",
    noPrinters:
      "Nessuna stampante ancora configurata. Utilizzare Aggiungi stampante per crearne una.",
    noSlots: "Questa stampante non ha slots configurato.",
    noSpoolAssigned: "Nessuna bobina assegnata.",
    outgoingWeight: "Peso in uscita (g)",
    outgoingWeightPromptTitle: "Imposta il peso della bobina in uscita",
    previewSingleMaterial: "{model} monomateriale",
    previewWithMultiMaterial: "{model} con multimateriale",
    registerLiveRfid: "Salva RFID",
    rfidOverridden: "RFID sovrascritto",
    rfidOverriddenHint:
      "Questo slot viene assegnato manualmente mentre la stessa identità RFID non registrata è ancora attiva.",
    rfidOverrideDialogHint:
      "Questo slot viene assegnato manualmente mentre AMS riporta ancora la stessa identità RFID non registrata. Salvalo sulla bobina selezionata quando sei pronto.",
    rfidOverrideNothingToSave:
      "Nessuna identità RFID non vuota è disponibile da salvare per questo slot.",
    rollResultCount: "{count, plural, one {# bobina} other {# bobine}}",
    rollResultMany: "bobine",
    rollResultOne: "bobina",
    searchAvailableRolls: "Cerca i rulli disponibili",
    searchRolls: "Cerca bobine per nome/venditore",
    showSlots: "Mostra slot",
    singleMaterialOnly: "Solo monomateriale",
    singleToolhead: "Testa utensile singola",
    slot: "Slot",
    slotCount: "{count, plural, one {# slot} other {# slot}}",
    slotCountMany: "slot",
    slotCountOne: "slot",
    slotOnboarding: "Configurazione AMS",
    slotOnboardingLiveIdentityChanged:
      "L'identità live AMS è cambiata prima del salvataggio. Riapri l'azione slot e conferma la bobina corrente.",
    slotOnboardingLiveSlotUnloaded:
      "AMS non segnala più una bobina carica in questo slot. Riapri l'azione slot quando la bobina è caricata.",
    slotOnboardingNeedsBorrowedOwner:
      "Inserisci da chi è stata presa in prestito la bobina prima di registrarla come presa in prestito.",
    slotOnboardingNeedsRfid:
      "Attendi un'identità RFID non vuota dal segnale AMS live prima di aggiungere e legare questa bobina.",
    slotOnboardingOccupied:
      "A questo slot è già assegnata una bobina. Cancellalo o scambialo attraverso il normale flusso slot prima di creare una nuova bobina dal segnale AMS live.",
    slotOnboardingOccupiedBeforeSave:
      "A questo slot ora è assegnata una bobina. Cancellalo o scambialo attraverso il normale flusso slot prima di aggiungere una nuova bobina da AMS.",
    slotUpdated: "Stampante slot aggiornata.",
    subtitle:
      "Gestisci slots e l'utilizzo del materiale collegato alla stampante.",
    success: "Riusciti",
    swapNoteOptional: "Scambia nota (facoltativo)",
    targetEmpty: "Obiettivo: slot vuoto",
    targetRoll: "Bobina bersaglio",
    toolhead: "Testina",
    unknownLiveRfid: "RFID non è registrato",
    unknownLiveRfidHint:
      "AMS ha segnalato un'identità RFID/AMS non registrata nell'inventario.",
    updateWeight: "Aggiorna il peso",
    usageRecorded: "Utilizzo della stampa registrato.",
    used: "Consumo",
    waitingForLiveIdentity:
      "Mostra l'ultimo incarico slot salvato fino all'arrivo di un'identità live più forte.",
    withAms: "Con AMS",
    withMmu: "Con MMU3",
    withMultiMaterial: "Multimateriale abilitato",
    withToolheads: "Testa multiutensile",
  },
  settings: {
    themeGraySoft: "Grigio · Morbido",
    themeGrayDeep: "Grigio · Profondo",
    themeBlueNight: "Blu · Notte",
    themeLightClean: "Chiaro · Pulito",
    searchPrinterModels: "Cerca modelli di stampante",
    printerBrand: "Produttore",
    customPrinterModel: "Nome modello personalizzato",
    printerModelsAll: "Tutti",
    printerModelsOther: "Altri",
    printerModelsNoResults: "Nessun risultato",

    "noMatchingSwatches": "Nessun campione di colore mancante corrisponde alla ricerca.",
    "autoSaveHint": "Le modifiche in questa pagina vengono salvate automaticamente.",
    "changeLibraryRole": "Cambia ruolo della libreria",
    "localDiagnosticsScope": "Questo dispositivo · database locale",
    "unsavedChanges": "Modifiche non salvate",
    "filamentDefaultsSaveGroupHint": "Salva il prezzo predefinito del gruppo. I prezzi delle bobine esistenti cambiano solo applicando il prezzo qui sotto.",
    "swatchSearch": "Cerca produttore, filamento, colore o ID",

    "catalogRefreshStatusUncertain": "Impossibile confermare lo stato. Controlla il registro di aggiornamento: l’aggiornamento potrebbe essere ancora in corso.",
    "catalogRefreshFailedNextStep": "L’aggiornamento non è stato completato. Controlla il registro prima di avviare un altro aggiornamento.",
    "catalogRefreshInterruptedNextStep": "L’aggiornamento è stato interrotto. Controlla il catalogo e il registro di aggiornamento prima di ricominciare.",
    "catalogAuditFailedNextStep": "Il controllo non è stato completato. Controlla il registro di aggiornamento, poi usa Trova materiali disponibili per riprovare.",
    "catalogHostUnavailableNextStep": "Il catalogo dell’Host non è disponibile. Controlla la connessione in Biblioteca e app web prima di riprovare.",
    "inventoryOverviewRetryPreview": "Riprova anteprima",
    "deviceVersionsTitle": "Versioni dell’app",
    "thisDevice": "Questo dispositivo",
    "hostVersionChecked": "Dall’ultimo controllo dell’Host",
    "hostVersionCached": "Dall’ultima istantanea dell’Host",
    "hostVersionUnknown": "Versione non comunicata",
    "deviceUpdateAvailable": "Aggiornamento disponibile",
    "deviceVersionCurrent": "Ultima versione pubblicata",
    "deviceVersionNewer": "Più recente della versione pubblicata",
    "deviceUpdatesUnchecked": "Aggiornamenti non verificati",
    "hostCatalogRunsHere": "Il catalogo viene aggiornato sull’Host. Aggiorna anche l’Host per ricevere le correzioni del catalogo.",
    "deviceVersionsIndependent": "L’aggiornamento di questo dispositivo non aggiorna l’Host.",
    "hostVersionRefresh": "Aggiorna stato dell’Host",
    "deviceLatestRelease": "Ultima pubblicata: {version}",
    "hostVersionUnverified": "La versione dell’app sull’Host non è disponibile finché l’Host configurato non viene verificato.",
    "hostVersionCachedHint": "Questa versione salvata potrebbe essere cambiata. Aggiorna lo stato dell’Host per verificarla.",
    importFileEmpty: "Il file è vuoto. Scegli un’esportazione contenente dati.",
    importJsonInvalid: "Il file JSON è danneggiato o incompleto. Esportalo o scaricalo di nuovo, poi riprova.",
    importBackupUnsupported: "Questa versione del backup non è supportata. Aggiorna Filament Manager o scegli un backup esportato da questa versione.",
    importBackupInvalid: "Questo non è un backup completo di Filament Manager. Scegli un backup JSON completo esportato dalla manutenzione del programma.",
    importInventoryInvalid: "Dati di inventario non validi. Usa un CSV o JSON esportato dall’inventario. Ogni riga richiede spool_id, material, filament_name e color_name; i pesi devono essere grammi interi non negativi.",
    importDataScopeHint: "Il CSV/JSON dell’inventario crea bobine o aggiorna quelle con lo stesso ID. Un backup completo sostituisce la libreria dopo la conferma. Esporta prima un backup completo per poter ripristinare i dati.",

    "bambuDiscoveryTitle": "Trova stampante Bambu",
    "bambuDiscoveryHint": "Ascolta brevemente gli annunci locali delle stampanti Bambu. Non viene inviato alcun codice di accesso.",
    "bambuDiscoveryFind": "Trova stampanti Bambu",
    "bambuDiscoveryScanning": "Ricerca stampanti...",
    "bambuDiscoveryListeningHint": "L’operazione può richiedere fino a 10 secondi mentre la stampante si annuncia.",
    "bambuDiscoveryEmpty": "Nessuna stampante Bambu si è annunciata su questa interfaccia. Riattiva la stampante e riprova.",
    "bambuDiscoveryUseForSetup": "Usa per la configurazione",
    "bambuDiscoveryRecoverSavedAddress": "Recupera indirizzo salvato",
    "bambuDiscoveryUnsavedChangesHint": "Salva o annulla le altre modifiche prima di recuperare un indirizzo stampante salvato.",
    "bambuDiscoveryRecoveryHint": "L’indirizzo salvato può essere recuperato dopo che l’identità di questa stampante è stata considerata attendibile.",
    "bambuDiscoveryDifferentPrinter": "Questa non è la stampante salvata. Puoi usarla solo per una nuova configurazione.",
    "bambuDiscoveryRecovered": "L’indirizzo salvato della stampante live è stato recuperato.",
    "bambuDiscoveryAutoFilled": "È stata trovata una stampante Bambu. L’indirizzo IP e il numero di serie sono stati compilati automaticamente. Nessun codice di accesso è stato modificato o inviato. Inserisci il codice di accesso, quindi verifica l’identità della stampante prima di salvare.",
    "bambuDiscoveryFailed": "Non è stato possibile trovare stampanti Bambu su questa rete.",
    "bambuLiveRecoveryFailed": "Non è stato possibile recuperare l’indirizzo salvato della stampante live.",
    updates: "Aggiornamenti",
    updateCheckHint:
      "Se attivato, controlla automaticamente GitHub al massimo una volta al giorno. Il download e l’installazione restano manuali.",
    automaticUpdateChecks: "Controlla automaticamente",
    remindMeLater: "Più tardi",
    checkForUpdates: "Controlla aggiornamenti",
    checkingForUpdates: "Controllo in corso…",
    updateAvailable: "È disponibile la versione {version}.",
    updateUpToDate: "La versione {version} è l’ultima pubblicata.",
    updateDevelopmentBuild:
      "Questa build è più recente dell’ultima versione pubblicata ({version}).",
    updateCheckFailed:
      "Impossibile controllare gli aggiornamenti. Riprova più tardi.",
    updateInfoUnavailable:
      "Le informazioni sulla versione non sono disponibili al momento. Riprova più tardi.",
    updateChannelDisabled:
      "Questa build non dispone di un canale di aggiornamento pubblico. Cerca versioni più recenti nel luogo da cui hai scaricato l’app.",
    viewRelease: "Vedi versione",
    downloadInstaller: "Scarica per {platform}",
    activeCleared: "Stampante attiva cancellata.",
    activePrinter: "Stampante attiva",
    activeUpdated: "Stampante attiva aggiornata.",
    addedPrinter: "Stampante aggiunta",
    addNewPrinter: "Aggiungi nuova stampante",
    addPrinter: "Aggiungi stampante",
    amsUnits: "Unità AMS",
    appearance: "Aspetto",
    auto: "Automatico (sistema)",
    autofillVisibleSwatches:
      "Compila automaticamente i campioni mancanti visibili",
    autoHint: "Auto segue la preferenza chiaro/scuro del tuo sistema.",
    bambuTheme: "Bambu",
    bambuThemeHelp: "Officina verde vivace",
    prusaTheme: "Prusa",
    prusaThemeHelp: "Officina arancione calda",
    backupDescription:
      "Esporta un backup JSON completo con inventario, cronologia e stampanti configurate.",
    backupExported:
      "Backup completo esportato (inventario, cronologia e stampanti).",
    backupExportGroup: "Backup ed esportazione",
    backupImported: "Backup completo importato correttamente.",
    backupImportGroup: "Importazione e convalida",
    backupTitle: "Backup",
    latestFullBackupExportOnDevice: "Ultima esportazione del backup completo su questo dispositivo",
    noFullBackupExportRecordedOnDevice: "Nessuna esportazione del backup completo è ancora registrata su questo dispositivo",
    backupValidationDone: "Convalida del backup completata.",
    backupValidationSummary: "Riepilogo della convalida del backup",
    bambuLiveAccessCode: "Codice di accesso",
    bambuLiveAmsLabel: "AMS",
    bambuLiveAmsReading:
      "AMS aggiornamento in corso. RFID e la corrispondenza dei vassoi possono sembrare temporaneamente incerti fino al termine della lettura.",
    bambuLiveAmsWeightBasis: "Base per bobina AMS",
    bambuLiveAmsWeightEstimate: "Stima AMS",
    bambuLiveBadge: "Vivere",
    bambuLiveCandidateCount: "candidati",
    bambuLiveCandidateNoRfidSaved: "Nessun RFID salvato",
    bambuLiveCandidateRfidSaved: "RFID salvato",
    bambuLiveCapturedFieldCount: "Campi acquisiti in questa sessione",
    bambuLiveCapturedGroupCaption: "Campi vivi catturati",
    bambuLiveCapturedTable: "Campi vivi catturati",
    bambuLiveCaptureLastUpdate: "Ultimo catturato",
    bambuLiveCapturePaused: "La cattura è in pausa",
    bambuLiveCapturePausedHint:
      "La sessione corrente viene bloccata finché non si avvia nuovamente l'acquisizione.",
    bambuLiveCaptureRunning: "La cattura è in esecuzione",
    bambuLiveCaptureRunningHint:
      "I burst live in arrivo vengono ora raccolti in questa sessione.",
    bambuLiveCaptureSeededFrom: "Seminato dallo stato vivo",
    bambuLiveCaptureStarted: "La cattura è iniziata",
    bambuLiveCaptureWaiting:
      "In attesa di aggiornamenti dal vivo sul campo. Avvia una stampa o lascia che la stampante riporti più dati mentre questo pannello è aperto.",
    bambuLiveCatalogCandidate: "Catalogo Bambu",
    bambuLiveCatalogCandidateCount: "voci di catalogo",
    bambuLiveCatalogLikelyMatch:
      "Singola probabile corrispondenza del catalogo Bambu in termini di materiale e colore dal vivo.",
    bambuLiveCatalogMultipleMatches:
      "Più voci del catalogo Bambu potrebbero corrispondere a questo filamento.",
    bambuLiveChangedFields: "Campi modificati",
    bambuLiveChartFieldLabel: "Campo grafico",
    bambuLiveChartHint:
      "Scegli un campo numerico per tracciare solo i valori acquisiti in questa sessione.",
    bambuLiveChartLatest: "Ultimo",
    bambuLiveChartNoFields:
      "Nessun campo numerico pronto per il grafico ancora",
    bambuLiveChartNoSamples:
      "Nessun campione numerico ancora per il campo selezionato.",
    bambuLiveChartRange: "Allineare",
    bambuLiveChartTitle: "Cattura grafico",
    bambuLiveChartWindow: "Campioni nella finestra di acquisizione",
    bambuLiveConfiguredHost: "host configurato",
    bambuLiveConfiguredSerial: "Seriale della stampante configurata",
    bambuLiveConnected: "Collegato",
    bambuLiveCopyRawPayload: "Copia il carico utile",
    bambuLiveCredentialsNote:
      "I codici di accesso vengono archiviati nel deposito sicuro delle credenziali del sistema operativo.",
    bambuLiveDiagnostics: "Diagnostica",
    bambuLiveDisabledNote:
      "Lasciare disabilitato per mantenere invariato il flusso corrente della stampante.",
    bambuLiveDisconnected: "Non connesso",
    bambuLiveExportCsv: "Esporta CSV",
    bambuLiveExternalSlotLabel: "Esterno slot",
    bambuLiveFieldCadence: "Intervallo medio visto",
    bambuLiveFieldChangeCadence: "Intervallo di modifica medio",
    bambuLiveFieldChanges: "Cambiamenti",
    bambuLiveFieldCount: "Campi di primo livello osservati",
    bambuLiveFieldPath: "Campo",
    bambuLiveFieldRecentValues: "Valori recenti",
    bambuLiveFieldResultCount: "{count, plural, one {# campo} other {# campi}}",
    bambuLiveFieldResultMany: "campi",
    bambuLiveFieldResultOne: "campo",
    bambuLiveFieldUpdated: "Visto l'ultima volta",
    bambuLiveFieldValue: "Valore",
    bambuLiveFilterAll: "Filtra: Tutto",
    bambuLiveFilterChanged: "Filtro: campi modificati",
    bambuLiveFilterFrequent: "Filtro: alta frequenza",
    bambuLiveFilterLabel: "Filtra i campi acquisiti",
    bambuLiveFilterRecent: "Filtro: Visto all'ultimo minuto",
    bambuLiveGroupAms: "AMS",
    bambuLiveGroupOther: "Altro",
    bambuLiveGroupPrint: "Stampa e stato",
    bambuLiveGroupTray: "Vassoio e patatine",
    bambuLiveHint:
      "Integrazione locale opzionale di sola lettura per osservare lo stato della stampante e di AMS.",
    bambuLiveHost: "Stampante host / IP",
    bambuLiveIdentitySignals: "Segnali di identità",
    bambuLiveInventoryLikelyMatch:
      "Singola probabile corrispondenza dell'inventario in base al materiale e al colore attivo.",
    bambuLiveInventoryMultipleMatches:
      "Più bobine di inventario potrebbero corrispondere a questo filamento.",
    bambuLiveInventoryNoMatch:
      "Nessuna corrispondenza chiara dell'inventario ancora.",
    bambuLiveInventoryNoRfidMatch:
      "L'identità RFID/AMS osservata non corrisponde a nulla nell'inventario.",
    bambuLiveInventoryRfidMatch:
      "Corrispondenza esatta dell'identità RFID/AMS con l'inventario.",
    bambuLiveLastSeen: "Visto l'ultima volta",
    bambuLiveMatchNoteConfiguredMismatch:
      "L'ultima identità RFID/AMS conosciuta non viene mappata in modo corretto al rullo attualmente configurato.",
    bambuLiveMatchNoteDuplicateIdentity:
      "Più bobine di inventario condividono questa identità RFID/AMS salvata.",
    bambuLiveMatchNoteDuplicateTrayIndex:
      "Più slots configurati condividono questo indice del vassoio.",
    bambuLiveMatchNoteExact:
      "Corrispondenza esatta dell'identità RFID/AMS con l'inventario.",
    bambuLiveMatchNoteLastKnownGood:
      "Mostra l'ultima identità RFID/AMS valida conosciuta fino all'arrivo di un aggiornamento più potente.",
    bambuLiveMatchNoteMultipleStoredMatch:
      "Più bobine memorizzate potrebbero corrispondere a questo vassoio live.",
    bambuLiveMatchNoteNoStoredMatch:
      "Nessuna bobina memorizzata chiara corrisponde a quest'ultima identità RFID/AMS conosciuta.",
    bambuLiveMatchNoteOneStoredMatch:
      "Una probabile bobina memorizzata corrisponde a quest'ultima identità RFID/AMS conosciuta.",
    bambuLiveMatchNotePresetSignal:
      "Impostazioni del filamento preimpostate: {preset}. Questo è un suggerimento su materiali/ambientazioni, non l'identità di un rullo.",
    bambuLiveMatchNoteUnknownIdentity:
      "AMS ha segnalato un'identità RFID/AMS non registrata nell'inventario.",
    bambuLiveMoreInventoryCandidates:
      "Nell'inventario sono presenti più bobine corrispondenti.",
    bambuLiveMqttConnected: "MQTT collegato",
    bambuLiveMqttExternalTrayLabel: "Vassoio esterno MQTT",
    bambuLiveMqttSecondaryExternalTrayLabel: "MQTT vassoio esterno secondario",
    bambuLiveMqttTrayLabel: "Vassoio MQTT",
    bambuLiveNoInventoryMatch: "Nessuna corrispondenza chiara nell'inventario",
    bambuLiveNoLiveStatusPoll:
      "Connesso, ma durante questo sondaggio non è arrivato lo stato MQTT in tempo reale.",
    bambuLiveNoNewStatusPoll:
      "In questo sondaggio non è arrivata alcuna nuova raffica MQTT. Mostra l'ultimo stato live noto e la diagnostica acquisita.",
    bambuLiveNozzleRange: "Gamma di ugelli",
    bambuLiveObservedDetails: "Dettagli osservati dal vivo",
    bambuLiveObservedEmpty:
      "Nessun dato in tempo reale ancora osservato. Questa sezione mostrerà successivamente i campi di stato in entrata, l'integrità della connessione e i valori AMS utili per questa stampante.",
    bambuLiveObservedRfidIdentity: "Identità RFID/AMS osservata",
    bambuLiveObservedSummary: "Riepilogo osservato",
    bambuLivePresetNozzleSuffix: "ugello da mm",
    bambuLivePresetSignal: "Impostazioni del filamento preimpostate",
    bambuLivePrinterOnline: "In linea",
    bambuLivePrinterSerial: "Seriale della stampante",
    bambuTlsCheckCurrent: "Verifica identità",
    bambuLiveAccessCodeSaved: "Codice di accesso salvato in modo sicuro",
    bambuLiveAccessCodeMissing: "Nessun codice di accesso salvato",
    bambuLiveAccessCodeSavedPlaceholder:
      "Salvato in modo sicuro — inserisci un nuovo codice per sostituirlo",
    bambuLiveAccessCodeReplacePending:
      "Il codice di accesso salvato verrà sostituito al salvataggio.",
    bambuLiveAccessCodeSavePending:
      "Il codice di accesso verrà salvato in modo sicuro al salvataggio.",
    bambuLiveAccessCodeClear: "Rimuovi il codice salvato",
    bambuLiveAccessCodeClearPending:
      "Il codice di accesso salvato verrà rimosso al salvataggio. Le connessioni in tempo reale resteranno in pausa finché non inserirai un nuovo codice.",
    bambuLiveAccessCodeKeep: "Mantieni il codice salvato",
    bambuLiveAccessCodeHostConfigured:
      "Sul computer host è salvato un codice di accesso.",
    bambuLiveAccessCodeHostMissing:
      "Sul computer host non è salvato alcun codice di accesso.",
    bambuTlsTrustTitle: "Identità della stampante",
    bambuTlsTrustTrusted: "Attendibile",
    bambuTlsTrustUnpaired: "Non ancora attendibile",
    bambuTlsTrustChanged: "Identità modificata",
    bambuTlsTrustPending: "Attendibilità in sospeso",
    bambuTlsClearPending: "Rimozione dell’attendibilità in sospeso",
    bambuTlsTrustTrustedHint:
      "Il certificato della stampante corrisponde all’identità salvata.",
    bambuTlsTrustUnpairedHint:
      "Il codice di accesso non verrà inviato finché non renderai esplicitamente attendibile questa identità della stampante.",
    bambuTlsTrustChangedHint:
      "L’identità della stampante è cambiata. La connessione è stata interrotta prima dell’invio del codice di accesso.",
    bambuTlsTrustPendingHint:
      "Questa identità della stampante diventerà attendibile al salvataggio.",
    bambuTlsClearPendingHint:
      "L’attendibilità verrà rimossa al salvataggio. Le connessioni in tempo reale resteranno bloccate finché non renderai nuovamente attendibile la stampante.",
    bambuTlsFingerprint: "Impronta digitale del certificato",
    bambuTlsFingerprintUnavailable:
      "Salva o verifica la connessione alla stampante per leggerne l’identità.",
    bambuTlsTrustCurrent: "Rendi attendibile questa identità",
    bambuTlsRetrustCurrent: "Rendi attendibile la nuova identità",
    bambuTlsForget: "Dimentica l’identità attendibile",
    bambuTlsUndoTrustChange: "Annulla la modifica dell’attendibilità",
    bambuLiveRawPayload: "Ultimi dati grezzi in tempo reale",
    bambuLiveRawPayloadCopied: "Payload live non elaborato copiato.",
    bambuLiveSecondaryExternalSlotLabel: "Secondario esterno slot",
    bambuLiveSection: "Stato Bambu in tempo reale",
    bambuLiveTitle: "Bambu Live",
    bambuLiveAddHint: "Connettiti ora per vedere lo stato della stampante, gli slot AMS, le temperature e il consumo di stampa. Puoi anche saltare questo passaggio e configurarlo in seguito.",
    bambuLiveMediaEnabled: "Modello e fotocamera",
    bambuLiveEnable: "Attiva Bambu Live",
    bambuLiveLocalOnly: "Si connette direttamente alla stampante sulla rete locale.",
    addPrinterWithLive: "Aggiungi stampante con Live",
    bambuLiveSignalContinuous: "Telemetria continua",
    bambuLiveSignalContinuousDesc:
      "Campi che sembrano normali aggiornamenti di stato/telemetria durante il funzionamento.",
    bambuLiveSignalEventDriven: "Segnali AMS guidati da eventi",
    bambuLiveSignalEventDrivenDesc:
      "AMS legge e sincronizza i campi di stato che tendono ad apparire attorno agli eventi.",
    bambuLiveSignalStable: "Metadati AMS stabili",
    bambuLiveSignalStableDesc:
      "RFID, impostazioni del filamento, materiale e metadati del vassoio osservati da AMS.",
    bambuLiveSlotLabel: "Slot",
    bambuLiveSortChangeCount: "Ordinamento: i più cambiati",
    bambuLiveSortChangeInterval: "Ordinamento: modifica più rapida",
    bambuLiveSortLabel: "Ordina i campi acquisiti",
    bambuLiveSortLastSeen: "Ordina: visti più di recente",
    bambuLiveSortPath: "Ordina: Campo",
    bambuLiveSortSeenInterval: "Ordina: il più veloce visto",
    bambuLiveStandaloneOnly:
      "Lo stato live Bambu è configurato su host desktop.",
    bambuLiveStartCapture: "Inizia la cattura",
    bambuLiveStatus: "Stato della connessione",
    bambuLiveStopCapture: "Interrompi la cattura",
    bambuLiveSummaryAmsHumidity: "AMS umidità",
    bambuLiveSummaryAmsStatus: "Stato AMS",
    bambuLiveSummaryExternalTray: "Vassoio esterno",
    bambuLiveSummaryJobState: "Stato lavorativo",
    bambuLiveNoActiveTray: "Nessuno slot attivo",
    bambuLiveSummaryTray: "Vassoio",
    bambuLiveTechnicalDetails: "Dettagli tecnici",
    bambuLiveTechnicalDetailsHint:
      "Identità grezza RFID, base del peso, preimpostazione, intervallo di temperatura e diagnostica della corrispondenza.",
    bambuLiveTrayEmptyUnknown: "Vuoto/sconosciuto",
    bambuLiveTrayLoaded: "Caricato",
    bambuLiveWaitingForStatusBurst:
      "Connesso, in attesa del prossimo burst di stato MQTT.",
    cachedReused: "Riutilizzato nella cache",
    catalogAllTypes: "Trova materiali",
    catalogRefreshClientHostOnly:
      "Gli aggiornamenti del catalogo del fornitore vengono inviati a host. Questo client mostra e modifica ancora il catalogo host condiviso.",
    catalogRefreshHelp:
      "Scegli un fornitore e un tipo di materiale per aggiungere nuovi prodotti e aggiornare il catalogo.",
    discoverCatalogMaterials: "Trova materiali disponibili",
    discoveringCatalogMaterials: "Ricerca dei materiali disponibili",
    availableCatalogMaterials: "Materiali disponibili",
    catalogDiscoveryHelp:
      "Controlla il negozio del fornitore con una piccola richiesta di sola lettura. Non importa nulla e non modifica lo stato del ciclo di vita del catalogo.",
    catalogDiscoveryEmpty:
      "Non è stato ancora trovato alcun tipo di materiale. Controlla la fonte del fornitore per creare l’elenco.",
    catalogDiscoverySuccess:
      "Sono disponibili {count} tipi di materiale da aggiornare.",
    selectOneMaterial: "Seleziona un tipo di materiale da aggiornare.",
    refreshSelectedMaterial: "Aggiorna {material}",
    catalogAuditBambuFailed:
      "Impossibile trovare i materiali Bambu disponibili. È stato mantenuto l’elenco precedente.",
    catalogAuditEsunFailed:
      "Impossibile trovare i materiali eSUN disponibili. È stato mantenuto l’elenco precedente.",
    catalogRefreshTitle: "Aggiornamenti del catalogo dei fornitori",
    catalogResetDone: "Riparazione del catalogo effettuata",
    catalogTabClientHelp:
      "Questo client mostra il catalogo host. Le correzioni dei campioni e gli aggiornamenti del catalogo del fornitore vengono salvati su host.",
    catalogTabHelp:
      "L'app viene fornita con un catalogo di semi locali. Gli aggiornamenti dei fornitori aggiungono prodotti appena scoperti e aggiornano le famiglie di materiali selezionate.",
    clientHostBackupRequiresPairing:
      "Associa questo client a host prima di esportare un backup host completo.",
    applicationDiagnosticsTitle: "Diagnostica dell’applicazione",
    applicationDiagnosticsDescription: "Controlla lo stato del database locale e scarica un file di supporto ripulito, senza contenuti dell’inventario né credenziali.",
    diagnosticsHealthy: "Integro",
    diagnosticsNeedsAttention: "Richiede attenzione",
    diagnosticsUnavailable: "Database non disponibile",
    diagnosticsRefreshFailed: "Impossibile aggiornare la diagnostica dell’applicazione.",
    diagnosticsLastGoodVisible: "L’ultimo risultato riuscito resta visibile.",
    diagnosticsSchema: "Schema corrente / supportato",
    diagnosticsDatabaseSize: "Dimensione database",
    diagnosticsQuickCheck: "Controllo rapido",
    diagnosticsForeignKeyCheck: "Controllo chiavi esterne",
    diagnosticsJournalMode: "Modalità journal",
    diagnosticsLocalPath: "Percorso database locale",
    diagnosticsCheckOk: "Superato",
    diagnosticsCheckIssues: "Problemi rilevati",
    diagnosticsCheckUnavailable: "Non disponibile",
    diagnosticsDownloadSupport: "Scarica file di supporto ripulito",
    diagnosticsSupportDownloaded: "File di supporto ripulito scaricato.",
    diagnosticsSupportDownloadFailed: "Impossibile scaricare il file di supporto ripulito.",
    clientHostOnlyMaintenance:
      "Questo dispositivo è un client. Il backup completo viene esportato dallo host accoppiato. Le azioni di importazione, ripristino e riparazione devono comunque essere eseguite sullo host in modo che i dati della libreria rimangano in un unico posto.",
    columnsHint:
      "Scegli modello, nome e capienza multimateriale. EXT rimane disponibile automaticamente.",
    companionAuth: "Aut",
    companionBoundaries: "Desktop-primi confini",
    companionBoundariesValue:
      "L'aggiornamento del catalogo, l'importazione/esportazione/ripristino, la sostituzione di slot occupato e i flussi di amministrazione più ampi rimangono per ora nell'app desktop.",
    companionCopyLaunchLink: "Copia il collegamento di avvio",
    companionCopyShellUrl: "Copia shell URL",
    companionHelp:
      "Aprire il browser shell dello stesso computer servito dall'app desktop. Ciò rimane limitato alla panoramica dell'inventario, ai collegamenti diretti delle bobine, alla registrazione/modifica/restituzione manuale del prestito, alla panoramica della stampante, alla revisione/cronologia del prestito in uscita con restituzione diretta, ai dettagli della bobina, agli aggiornamenti specifici di stato/posizione, all'aggiornamento manuale del peso, all'assegnazione/cancellazione di base della stampante-slot e alla creazione del prestito in uscita di bobine selezionate mentre desktop rimane la fonte della verità.",
    companionMode: "Portata",
    companionOpenBrowser: "Apri nel browser",
    companionRefreshStatus: "Aggiorna stato",
    companionScope: "Ambito del browser corrente",
    companionScopeValue:
      "Panoramica dell'inventario, collegamenti diretti delle bobine, registrazione/modifica/restituzione manuale del prestito in entrata, panoramica della stampante, revisione/cronologia del prestito in uscita con restituzione diretta, dettagli della bobina, aggiornamenti specifici di stato/posizione, aggiornamento manuale del peso, assegnazione/cancellazione stampante-slot di base e creazione prestito in uscita di bobina selezionata.",
    companionShellUrl: "Shell URL",
    companionShellUrlCopied: "Companion shell URL copiato.",
    companionShellUrlHint: "Servito localmente dall'app desktop.",
    companionSourceOfTruth: "Fonte della verità",
    companionSourceOfTruthHint:
      "I flussi del browser attraversano il limite del servizio/API di proprietà di desktop invece di toccare direttamente SQLite.",
    companionSourceOfTruthValue: "Applicazione Desktop + SQLite",
    companionStatus: "Stato Companion",
    companionStatusHint:
      "L'API loopback e il browser shell sono ospitati dal processo desktop.",
    companionStatusRunning: "Corsa",
    companionStatusStopped: "Non correre",
    companionStatusUnreachable: "Non rispondere",
    companionTitle: "Browser locale companion",
    confirmBulkSwatch:
      "Compilare automaticamente i campioni per tutte le voci mancanti visibili?",
    confirmBulkSwatchAction: "Conferma il riempimento automatico",
    confirmBulkSwatchTapAgain:
      "Fai di nuovo clic su Compila automaticamente i campioni mancanti visibili per confermare.",
    confirmBulkSwatchVisible:
      "Applicare i colori suggeriti alle voci visibili {count}?",
    confirmDeletePrinter: "Elimina stampante",
    confirmDeletePrinterSuffix: "e le sue assegnazioni slot?",
    confirmDeleteTapAgain:
      "Fare di nuovo clic su Rimuovi per confermare l'eliminazione della stampante",
    confirmImportBackup:
      "Vuoi importare il backup completo adesso?\n\nCiò sostituirà l'inventario corrente, la cronologia, le stampanti configurate e i dati di manutenzione.",
    confirmRemove: "Conferma la rimozione",
    confirmResetApp:
      "Reimpostare i dati dell'app?\n\nCiò cancella l'inventario, le mappature delle stampanti, la cronologia di stampa, la lista dei desideri e i browser associati a LAN attendibili. Le voci del catalogo vengono conservate.",
    confirmResetAppAction: "Conferma il ripristino dei dati dell'app",
    confirmResetAppTapAgain:
      "Fai nuovamente clic su Ripristina dati app per confermare.",
    confirmResetCatalogs:
      "Riparare il catalogo?\n\nIl catalogo dei semi raggruppati viene ripristinato. Vengono rimosse solo le voci di catalogo non utilizzate e non seminate; i riferimenti all'inventario e alla lista dei desideri vengono conservati.",
    confirmResetCatalogsAction: "Conferma la riparazione del catalogo",
    confirmResetCatalogsTapAgain:
      "Fare nuovamente clic su Ripara catalogo per confermare.",
    created: "creato",
    current: "Attuale",
    dark: "Scuro",
    desktopOnly:
      "Le impostazioni sono disponibili solo nella build dell'app desktop.",
    detailFetches: "Recupero dei dettagli",
    discoveredMaterials: "Materiali scoperti",
    enableBambuLive: "Abilita lo stato in tempo reale",
    filamentDefaultsUnknownWeight: "Peso nominale sconosciuto",
    filamentDefaultsLoadError: "Impossibile caricare gli standard del filamento.",
    filamentDefaultsSaveCurrencyError: "Impossibile salvare la valuta predefinita.",
    filamentDefaultsSaveGroupError: "Impossibile salvare il prezzo del gruppo di filamenti.",
    filamentDefaultsApplyError: "Impossibile applicare i prezzi del filamento.",
    filamentDefaultsSettingsRepair:
      "Alcuni standard del filamento salvati non erano validi o non corrispondevano più a questa libreria e sono stati esclusi. Il salvataggio di uno standard valido ripara le impostazioni memorizzate.",
    filamentDefaultsSettingsRepairReadOnly:
      "Alcuni standard del filamento salvati non erano validi o non corrispondevano più alla libreria dell’host e sono stati esclusi. Riparali nell’app desktop dell’host.",
    filamentDefaultsReceiptBatchLocked: "Protetta dall’assegnazione prezzi in blocco",
    filamentDefaultsReceiptManual: "Deve essere aggiornata manualmente",
    filamentDefaultsReceiptBorrowed: "La bobina presa in prestito non è stata modificata",
    filamentDefaultsReceiptInactive: "La bobina storica non è stata modificata",
    filamentDefaultsReceiptAlreadyPriced: "Aveva già un prezzo",
    filamentDefaultsReceiptSkipped: "Non aggiornata",
    filamentDefaultsSelectSpool: "Seleziona bobina",
    filamentDefaultsSelectHistoricalSpool:
      "Imposta il prezzo della bobina storica e proteggila dai successivi aggiornamenti di gruppo",
    filamentDefaultsHistoricalSelectionHint:
      "Non viene mai selezionata automaticamente. Può ricevere una sola volta il prezzo mancante e resterà poi protetta dagli aggiornamenti di gruppo.",
    filamentDefaultsBatchLocked: "Bloccata per aggiornamenti in blocco",
    filamentDefaultsBorrowed: "Presa in prestito",
    filamentDefaultsHistorical: "Storica",
    filamentDefaultsCurrentPrice: "Prezzo attuale",
    filamentDefaultsMissingPrice: "Prezzo mancante",
    filamentDefaultsReceipt: "Ultima ricevuta dell’aggiornamento prezzi",
    filamentDefaultsReceiptHint:
      "Questa ricevuta resta qui finché non la chiudi o esegui un altro aggiornamento dei prezzi.",
    filamentDefaultsReceiptCommitted: "{updated} aggiornate · {skipped} non aggiornate",
    filamentDefaultsReceiptCommittedProtected:
      "{updated} aggiornate · {protected} protette da successivi aggiornamenti di gruppo · {skipped} non aggiornate",
    filamentDefaultsReceiptNotCommitted: "L’operazione sui prezzi non è stata salvata.",
    filamentDefaultsDismissReceipt: "Chiudi ricevuta",
    filamentDefaultsNotUpdated: "Non aggiornata",
    filamentDefaultsReceiptNoSkips:
      "Ogni bobina selezionata e idonea è stata aggiornata.",
    filamentDefaultsReceiptUpdatedList:
      "{count, plural, one {Mostra # bobina aggiornata} other {Mostra # bobine aggiornate}}",
    filamentDefaultsReceiptPriceSetProtected:
      "Prezzo impostato · Protetta da successivi aggiornamenti di gruppo",
    filamentDefaultsCurrency: "Valuta di acquisto predefinita",
    filamentDefaultsCurrencyHint:
      "Usata come valuta iniziale per i nuovi prezzi individuali e gli standard dei gruppi di filamenti. I dati di acquisto esistenti non vengono modificati automaticamente.",
    filamentDefaultsHostOwned:
      "Gestisci gli standard del filamento per l’intera libreria nell’app desktop dell’host.",
    filamentDefaultsCurrencyCode: "Codice valuta di tre lettere",
    filamentDefaultsCurrencyCodeHint:
      "Per esempio NOK, EUR o USD. Salvare questo standard non riscrive mai i prezzi delle bobine esistenti.",
    filamentDefaultsCurrencyInvalid: "Inserisci esattamente tre lettere.",
    filamentDefaultsCurrencyPlaceholder: "NOK",
    filamentDefaultsSaveCurrency: "Salva valuta predefinita",
    filamentDefaultsGroupPrices: "Prezzi dei gruppi di filamenti",
    filamentDefaultsGroupPricesHint:
      "I gruppi sono creati da fornitore, materiale, serie del filamento e peso nominale della bobina. Il colore non divide un gruppo di prezzo. Nessun prezzo del fornitore è preimpostato.",
    filamentDefaultsNoSpools:
      "Non sono disponibili bobine per l’assegnazione dei prezzi per gruppo.",
    filamentDefaultsSpools: "{count, plural, one {# bobina} other {# bobine}}",
    filamentDefaultsGroups:
      "{count, plural, one {# gruppo di prezzo} other {# gruppi di prezzo}}",
    filamentDefaultsWithoutPrice: "senza prezzo",
    filamentDefaultsWithoutCurrency: "senza valuta",
    filamentDefaultsLocked: "bloccate",
    filamentDefaultsGroupPrice: "Prezzo per bobina",
    filamentDefaultsCurrencyCodeShort: "Valuta",
    filamentDefaultsSaveGroupDefault: "Salva standard del gruppo",
    filamentDefaultsBatchMode: "Modalità di assegnazione prezzi",
    filamentDefaultsMissingOnly: "Solo prezzi mancanti",
    filamentDefaultsMissingOnlyHint: "Mantiene tutti i prezzi individuali esistenti.",
    filamentDefaultsOverwrite: "Aggiorna i prezzi selezionati",
    filamentDefaultsOverwriteHint:
      "Sostituisce i prezzi individuali esistenti dopo una conferma separata.",
    filamentDefaultsSelectGroup:
      "{count, plural, one {Seleziona la # bobina attiva} other {Seleziona tutte le # bobine attive}}",
    filamentDefaultsHistoricalSelectionRemoved:
      "{count, plural, one {# bobina storica è stata rimossa dalla selezione perché la sovrascrittura non può modificarla.} other {# bobine storiche sono state rimosse dalla selezione perché la sovrascrittura non può modificarle.}}",
    filamentDefaultsHistoricalProtectionHint:
      "Le bobine storiche ed esaurite sono protette ed escluse per impostazione predefinita. In Solo prezzi mancanti, una bobina storica senza prezzo può essere selezionata singolarmente; la sua protezione resterà attiva anche in seguito.",
    filamentDefaultsSelected: "{count, plural, one {# selezionata} other {# selezionate}}",
    filamentDefaultsWillUpdate: "Da aggiornare",
    filamentDefaultsWillUpdateCount:
      "{count, plural, one {# verrà aggiornata} other {# verranno aggiornate}}",
    filamentDefaultsOverwritePreview:
      "{count, plural, one {# prezzo esistente verrà sostituito} other {# prezzi esistenti verranno sostituiti}}, di cui {manual, plural, one {# prezzo impostato individualmente} other {# prezzi impostati individualmente}}.",
    filamentDefaultsLockedPreview:
      "{count, plural, one {# bobina selezionata e bloccata verrà ignorata e indicata nella ricevuta per un intervento manuale.} other {# bobine selezionate e bloccate verranno ignorate e indicate nella ricevuta per un intervento manuale.}}",
    filamentDefaultsHistoricalMissingPreview:
      "{count, plural, one {# bobina storica selezionata intenzionalmente riceverà il prezzo mancante e resterà protetta dai successivi aggiornamenti di gruppo.} other {# bobine storiche selezionate intenzionalmente riceveranno il prezzo mancante e resteranno protette dai successivi aggiornamenti di gruppo.}}",
    filamentDefaultsCurrencyOnlyPreview:
      "{count, plural, one {# prezzo esistente viene mantenuto mentre viene aggiunta la valuta mancante.} other {# prezzi esistenti vengono mantenuti mentre viene aggiunta la valuta mancante.}}",
    filamentDefaultsManualPreview:
      "{count, plural, one {# bobina non ha un prezzo ma usa già un’altra valuta. Richiede un intervento manuale e verrà indicata nella ricevuta.} other {# bobine non hanno un prezzo ma usano già un’altra valuta. Richiedono un intervento manuale e verranno indicate nella ricevuta.}}",
    filamentDefaultsBorrowedPreview:
      "{count, plural, one {# bobina presa in prestito non verrà modificata.} other {# bobine prese in prestito non verranno modificate.}}",
    filamentDefaultsReviewOverwrite: "Rivedi e conferma la sovrascrittura",
    filamentDefaultsApplyMissing: "Assegna un prezzo alle bobine senza prezzo",
    filamentDefaultsApplyMissingAndProtect:
      "Imposta i prezzi mancanti e proteggi le bobine storiche",
    filamentDefaultsConfirmOverwrite: "Conferma sovrascrittura dei prezzi",
    filamentDefaultsOverwriteReview: "Revisione della sovrascrittura",
    filamentDefaultsOverwriteConfirmationWarning:
      "{count, plural, one {# prezzo esistente verrà sostituito.} other {# prezzi esistenti verranno sostituiti.}} {manual, plural, one {# è stato impostato individualmente.} other {# sono stati impostati individualmente.}} Questa operazione non modifica i blocchi per aggiornamenti in blocco delle singole bobine.",
    filamentDefaultsExistingPrices: "Prezzi esistenti",
    filamentDefaultsWillSkip: "Da ignorare",
    filamentDefaultsConfirmOverwriteAction:
      "{count, plural, one {Conferma l’aggiornamento del prezzo per # bobina} other {Conferma l’aggiornamento dei prezzi per # bobine}}",
    lowStockThresholds: "Soglie per scorte basse",
    lowStockThresholdsHint:
      "Imposta un valore predefinito per la libreria e sostituiscilo solo per i materiali che richiedono un punto di riordino diverso.",
    lowStockThresholdsReadOnly:
      "Gestisci queste soglie per l’intera libreria nell’app desktop dell’host.",
    lowStockPolicyRepair:
      "I criteri salvati per le scorte basse sono danneggiati. Inventario e statistiche restano indisponibili finché non salvi qui una sostituzione valida; il valore di 200 g riportato sotto è solo una proposta di ripristino.",
    lowStockDefaultThreshold: "Soglia predefinita",
    lowStockMaterialOverrides: "Eccezioni per materiale",
    lowStockMaterialInheritance:
      "I materiali senza eccezione ereditano il valore predefinito della libreria.",
    lowStockOverridesDefault: "Sostituisce il valore predefinito",
    lowStockThresholdGrams: "Soglia (g)",
    lowStockUseDefault: "Usa valore predefinito",
    lowStockAllMaterialsInherit:
      "Attualmente tutti i materiali ereditano la soglia predefinita.",
    lowStockMaterial: "Materiale",
    lowStockChooseMaterial: "Scegli materiale",
    lowStockNewOverrideThreshold: "Nuova soglia personalizzata",
    lowStockSetOverride: "Imposta eccezione",
    lowStockSelectedMaterialInheritance:
      "Senza un’eccezione, questo materiale eredita {count, number} g.",
    lowStockThresholdValidation: "Inserisci un numero intero compreso tra 1 e 100000 g.",
    lowStockSaving: "Salvataggio delle soglie…",
    lowStockSave: "Salva soglie",
    lowStockSaved: "Soglie per scorte basse salvate.",
    lowStockSaveError: "Impossibile salvare le soglie per scorte basse.",
    tabFilamentDefaults: "Standard del filamento",
    error: {
      addPrinter: "Impossibile aggiungere la stampante.",
      bambuLiveFieldsRequired:
        "Host, codice di accesso e seriale della stampante sono richiesti quando lo stato live Bambu è abilitato.",
      bambuLiveIdentityCheckFailed:
        "Impossibile verificare l'identità della stampante.",
      bambuLiveTrustRequired:
        "Verifica l'identità della stampante e contrassegnala come attendibile prima di abilitare lo stato Bambu in tempo reale.",
      copyBambuLiveRawPayload:
        "Impossibile copiare il payload live non elaborato.",
      copyCompanionShellUrl: "Impossibile copiare companion shell URL.",
      copyTrustedLanPairing:
        "Impossibile copiare il collegamento di accoppiamento LAN attendibile.",
      createTrustedLanPairing:
        "Impossibile creare un collegamento di accoppiamento LAN affidabile.",
      deletePrinter: "Impossibile eliminare la stampante.",
      exportBackup: "Impossibile esportare il backup completo.",
      exportInventoryCsv: "Impossibile esportare l'inventario CSV.",
      exportInventoryJson: "Impossibile esportare l'inventario JSON.",
      importBackup: "Impossibile importare il backup completo.",
      importData: "Impossibile importare il file selezionato.",
      invalidSwatchHex:
        "Valore campione non valido. Utilizza #RGB, #RRGGBB, gradient(...) o multi(...).",
      inventoryOverviewPrint:
        "Impossibile creare il PDF dell'etichetta dell'inventario.",
      librarySyncClearClientAuth:
        "Impossibile rimuovere l'abbinamento client desktop salvato.",
      librarySyncDeviceNameSave: "Impossibile salvare il nome del dispositivo.",
      librarySyncHostCheck: "Impossibile controllare lo host configurato.",
      librarySyncLinkHost:
        "Impossibile collegare questo dispositivo alla libreria host.",
      librarySyncPairHost:
        "Impossibile associare questo client desktop a host.",
      librarySyncPairingLinkRequired:
        "Incolla il collegamento di accoppiamento completo dallo host in modo che il client possa rilevare automaticamente lo host.",
      librarySyncPrinterWriteRequiresPairing:
        "Associa questo client desktop a host prima di cambiare stampante.",
      librarySyncSave:
        "Impossibile salvare le impostazioni del ruolo della libreria.",
      librarySyncSnapshot: "Impossibile recuperare l'istantanea host.",
      load: "Impossibile caricare le impostazioni.",
      loadTrustedLanCompanion:
        "Impossibile caricare lo stato companion della LAN attendibile.",
      loadTrustedLanPairedBrowsers:
        "Impossibile aggiornare i client associati.",
      printerRequired: "Il nome e il modello della stampante sono obbligatori.",
      resetApp: "Impossibile reimpostare i dati dell'app.",
      resetCatalogs: "Impossibile riparare il catalogo.",
      revokeAllTrustedLanBrowsers:
        "Impossibile revocare i client LAN attendibili.",
      revokeTrustedLanBrowser:
        "Impossibile revocare il client della LAN attendibile.",
      saveSwatch:
        "Impossibile salvare il campione per il filamento selezionato.",
      saveTrustedLanConfig:
        "Impossibile salvare le impostazioni companion della LAN attendibile.",
      setActive: "Impossibile impostare la stampante attiva.",
      trustedLanNoInterface:
        "Scegli un'interfaccia privata prima di accendere il server dell'app Web.",
      updatePrinter: "Impossibile aggiornare la stampante.",
      validateBackup: "Impossibile convalidare il file di backup.",
    },
    exportFullBackup: "Esporta backup completo (JSON)",
    exportInventoryCsv: "Esporta inventario CSV",
    exportInventoryJson: "Esporta inventario JSON",
    failed: "fallito",
    filamentsPerMmu: "Filamenti secondo MMU3",
    help: "Aiuto",
    helpHint:
      "Apri il tour visivo del prodotto per visualizzare gli screenshot dei principali flussi di lavoro desktop e Companion oppure utilizza il manuale testuale per conoscere il comportamento passo dopo passo.",
    hideObservedDetails: "Nascondi i dettagli osservati",
    hideRefreshLog: "Nascondi registro di aggiornamento",
    importDataFile: "Importa file di backup/dati",
    importDetectedInventoryCsv: "Inventario CSV",
    importDetectedInventoryJson: "Inventario JSON",
    importFullBackup: "Importa il backup completo",
    importSource: "Fonte",
    inventoryCsvExported: "Inventario CSV esportato.",
    inventoryImportDone: "Importazione dell'inventario completata.",
    inventoryJsonExported: "Inventario JSON esportato.",
    inventoryOverviewBuilderSubtitle:
      "Scegli il formato carta, rivedi le pagine e salva un PDF pronto per la stampa.",
    inventoryOverviewBuilderTitle:
      "Crea un foglio di etichette per l'inventario",
    inventoryOverviewEmpty:
      "Nessuna bobina di filamento a portata di mano da includere.",
    inventoryOverviewLabelCount: "Etichette {count} · {perPage} per pagina",
    inventoryOverviewNextPage: "Pagina successiva",
    inventoryOverviewPageCount: "Pagina {page} di {pages}",
    inventoryOverviewPaperA4: "A4",
    inventoryOverviewPaperA4Hint: "210×297 mm",
    inventoryOverviewPaperFormat: "Formato cartaceo",
    inventoryOverviewPaperLetter: "US Letter",
    inventoryOverviewPaperLetterHint: "8,5 × 11 pollici · 216 × 279 mm",
    inventoryOverviewPerPage: "etichette per pagina",
    inventoryOverviewPreview: "Anteprima del foglio",
    inventoryOverviewPreviousPage: "Pagina precedente",
    inventoryOverviewPrint: "Fogli di etichette per inventario",
    inventoryOverviewPrintAction:
      "Crea un foglio di etichette per l'inventario",
    inventoryOverviewPrintDone:
      "PDF etichetta inventario salvato in Download: {path}",
    inventoryOverviewPrintHint:
      "Crea fogli di etichette QR per ogni bobina a disposizione, utilizzando lo stesso layout leggibile di 60 × 24 mm delle singole etichette.",
    inventoryOverviewPrintSave: "Salva PDF nei download",
    inventoryOverviewPrintSaving: "Salvataggio del PDF...",
    inventoryOverviewRendering: "Preparazione dei fogli di etichette...",
    inventoryOverviewSingleLabelHint:
      "Hai bisogno di una sola etichetta? Apri la bobina in Inventario e scegli Crea etichetta QR.",
    languageSelected: "Lingua selezionata: {language}.",
    language: "Lingua",
    languageHint:
      "Scegli la lingua dell'app per tutte le visualizzazioni principali.",
    libraryRoleLabel: "Ruolo della biblioteca",
    librarySyncAdvancedHint:
      "Aprilo solo quando hai bisogno di dati diagnostici o di snapshot memorizzati nella cache.",
    librarySyncAdvancedTitle: "Dettagli host avanzati",
    librarySyncBackupAutoValidated:
      "Il backup esportato è stato convalidato automaticamente ed è pronto per l'uso nel flusso guidato di modifica del ruolo.",
    librarySyncCachedSnapshot: "Istantanea host memorizzata nella cache",
    librarySyncCheckHost: "Controllare host",
    librarySyncChecking: "Controllo...",
    librarySyncClearClientAuth: "Rimuovi l'accoppiamento",
    librarySyncClient: "Cliente",
    librarySyncClientAuthCleared:
      "L'associazione del client Desktop è stata rimossa da questo dispositivo.",
    librarySyncClientAuthExpiresAt: "La sessione scade",
    librarySyncClientAuthHint:
      "Incolla un collegamento di accoppiamento di breve durata dallo host per sbloccare le azioni di sincronizzazione desktop protette.",
    librarySyncClientAuthInput: "Collegamento di accoppiamento",
    librarySyncClientAuthNeedsRepair: "È necessaria una nuova associazione",
    librarySyncClientAuthPaired: "Accoppiato",
    librarySyncClientAuthPairedAt: "Accoppiato",
    librarySyncClientAuthPersistentHint:
      "Questo client rimane associato finché non rimuovi l'associazione qui o su host.",
    librarySyncClientAuthRepairHint:
      "Se questo client desktop usa ancora un indirizzo IP numerico, rimuovi la vecchia associazione e associalo di nuovo usando un nuovo link fornito dall'host.",
    librarySyncClientAuthTitle: "Associazione client Desktop",
    librarySyncClientAuthUnpaired: "Non accoppiato",
    librarySyncClientHint:
      "Questo dispositivo si connette a un altro host e mantiene una cache di fallback di sola lettura quando host non è disponibile.",
    librarySyncClientPaired:
      "Client Desktop abbinato a host. Ora è possibile abilitare le azioni di sincronizzazione protette.",
    librarySyncClientPairingFlowHint:
      "Inizia con un collegamento di accoppiamento di breve durata da host. Il client utilizza quel collegamento per rilevare, verificare e connettersi automaticamente allo host corretto.",
    librarySyncConfirmAgain: "Fare nuovamente clic per confermare",
    librarySyncConfirmArmedHint:
      "Un altro clic conferma questo cambio di ruolo.",
    librarySyncConfirmSwitchToClient: "Passa al cliente",
    librarySyncConfirmSwitchToHost: "Passa a Host",
    librarySyncConfirmSwitchToStandalone: "Passa alla modalità autonoma",
    librarySyncConnectHint:
      "Immettere prima l'indirizzo host. Quindi controllalo prima di collegare questo dispositivo.",
    librarySyncConnectTitle: "Connettersi a host",
    librarySyncCurrentHost: "host attuale",
    librarySyncDeviceName: "Nome del dispositivo",
    librarySyncDeviceNamePlaceholder: "PC dell'officina",
    librarySyncDeviceNameSaved: "Nome del dispositivo salvato.",
    librarySyncDeviceNameSavedStatus: "Salvato",
    librarySyncDeviceNameUnsaved: "Modifiche non salvate",
    librarySyncFetchSnapshot: "Recupera l'istantanea",
    librarySyncHideAdvanced: "Nascondi dettagli",
    librarySyncHint:
      "Scegli se questo dispositivo rimane solo locale, ospita la libreria condivisa o si connette a un altro host.",
    librarySyncHost: "Host",
    librarySyncHostCheckOk: "Controllo Host superato.",
    librarySyncHostCheckPairingInvalid:
      "Host è raggiungibile, ma l'associazione del client desktop deve essere aggiornata.",
    librarySyncHostHint:
      "Questo dispositivo è pronto per host libreria per altri desktop o client browser.",
    librarySyncHostUrl: "Host URL",
    librarySyncImportedOnClientHint:
      "Questo dispositivo è ora preparato come il prossimo host. Esamina i ruoli della Biblioteca e salva quando sei pronto per subentrare.",
    librarySyncLastChecked: "Ultimo controllo",
    librarySyncLastReachable: "Ultimo raggiungibile",
    librarySyncLastStatus: "Ultimo stato host",
    librarySyncLibraryId: "Identificativo della biblioteca",
    librarySyncLinkedHost:
      "Questo dispositivo è ora collegato alla libreria host selezionata.",
    librarySyncLinkHost: "Collega questo dispositivo allo host selezionato",
    librarySyncMigrationStepExport:
      "Esporta un backup completo dall'attuale host",
    librarySyncMigrationStepExportHint:
      "Utilizza il pulsante di esportazione qui sotto prima di importare sul computer successivo.",
    librarySyncMigrationStepImport:
      "Importa il backup completo su questo dispositivo",
    librarySyncMigrationStepImportHint:
      "Importa qui il backup host prima che questo dispositivo prenda il sopravvento.",
    librarySyncNoSnapshotHint:
      "Recupera uno snapshot host per mantenere disponibile una piccola visualizzazione di sola lettura qui.",
    librarySyncNoSnapshotYet: "Nessuno snapshot ancora memorizzato nella cache",
    librarySyncOpenMaintenance: "Strumenti di manutenzione aperti",
    librarySyncPairHost: "Associa il client desktop",
    librarySyncPairingInvalid:
      "Collegamento di accoppiamento non valido. Crea un nuovo collegamento di accoppiamento su host e riprova.",
    librarySyncRefreshingSnapshot: "Aggiornamento dell'istantanea in corso...",
    librarySyncRemoteAuth: "Modalità di autenticazione",
    librarySyncRemoteDevice: "Dispositivo remoto",
    librarySyncRemoteLibraryId: "ID della libreria remota",
    librarySyncRemoteMode: "Ruolo remoto",
    librarySyncRenewPairing: "Rinnova l'accoppiamento",
    librarySyncRenewPairingInfo:
      "L'abbinamento salvato è stato cancellato. Incolla un nuovo collegamento di accoppiamento da host per continuare.",
    librarySyncRoleChangeAutoValidatedHint:
      "L'ultimo backup esportato è stato convalidato automaticamente in questo flusso guidato.",
    librarySyncRoleChangeClientHint:
      "La modalità client prevede una connessione host. Dopo il passaggio, utilizzare l'accoppiamento client Desktop per connettere questo dispositivo allo host che si desidera utilizzare.",
    librarySyncRoleChangeClientLocalHint:
      "Questo client normalmente si aspetta una libreria host. È possibile esportare un backup completo sull'attuale host e importarlo successivamente in Manutenzione programma se si desidera continuare localmente.",
    librarySyncRoleChangeClientToHostHint:
      "Questo client diventa il proprio host dopo il passaggio. Se in seguito si desidera spostare i dati della libreria dall'attuale host, creare lì un backup completo e importarlo successivamente in Manutenzione programma su questo dispositivo.",
    librarySyncRoleChangeValidateImportHint:
      "Convalida lo stesso backup qui. Tale backup può essere importato successivamente in Manutenzione del programma sul dispositivo che dovrebbe continuare con la libreria.",
    librarySyncSave: "Salva ruolo libreria",
    librarySyncSaved: "Impostazioni del ruolo della libreria salvate.",
    librarySyncSaveDeviceName: "Salva il nome del dispositivo",
    librarySyncSaveHint:
      "I cambiamenti di ruolo aprono un flusso guidato. Niente viene salvato finché non confermi.",
    librarySyncSaving: "Risparmio...",
    librarySyncShowAdvanced: "Mostra dettagli",
    librarySyncSnapshotAssigned: "Assegnato",
    librarySyncSnapshotCapturedAt: "Catturato",
    librarySyncSnapshotInUse: "In uso",
    librarySyncSnapshotLoans: "Prestiti attivi",
    librarySyncSnapshotLowStock: "Scorte basse",
    librarySyncSnapshotPrinters: "Stampanti",
    librarySyncSnapshotRefreshed: "Istantanea Host aggiornata.",
    librarySyncSnapshotTotalSpools: "Bobine totali",
    librarySyncStandalone: "Autonomo",
    librarySyncStandaloneHint:
      "Questo dispositivo continua a utilizzare solo la propria libreria locale.",
    librarySyncStandaloneWebappHint:
      "Questo dispositivo mantiene la propria libreria locale e fornisce anche l'app Web da qui.",
    librarySyncStatusCached: "Memorizzato nella cache",
    librarySyncStatusLive: "Vivere",
    librarySyncStatusOffline: "Non in linea",
    librarySyncStepDone: "Fatto",
    librarySyncStepPending: "In attesa di",
    librarySyncTitle: "Ruoli della biblioteca",
    librarySyncUseCheckedHost: "Usa questo host selezionato",
    libraryTabHint: "",
    libraryTabTitle: "Libreria e app web",
    libraryWebappLabel: "Applicazione Web",
    libraryWebappRunning: "Corsa",
    libraryWebappRunsOnHost: "Funziona su host",
    libraryWebappToggle: "Abilita l'app Web",
    license: "Licenza",
    licenseHelp:
      "Filament Manager è open source. Le versioni distribuite modificate e le versioni modificate utilizzate su una rete devono rendere disponibile la fonte corrispondente con la stessa licenza.",
    light: "Chiaro",
    maintenance: "Manutenzione",
    missingSwatches: "Campioni mancanti",
    mmuUnits: "Unità MMU3",
    multiUnits: "Unità multimateriali",
    noActivePrinter: "Nessuna stampante attiva",
    noBackupValidationYet:
      "Convalida un file di backup qui per visualizzare i dettagli di compatibilità prima dell'importazione.",
    noMissingSwatches: "Nessun campione mancante da riempire.",
    printerDiscardChanges: "Annulla modifiche",
    printerDiscardHint:
      "Le modifiche andranno perse e la stampante manterrà la configurazione corrente.",
    printerDiscardTitle: "Eliminare le modifiche alla stampante non salvate?",
    printerKeepEditing: "Continua a modificare",
    printerModel: "Modello della stampante",
    printerName: "Nome della stampante",
    printerNoChanges: "Nessuna modifica da salvare",
    printerUnsavedChanges: "Modifiche non salvate",
    productTour: "Visita del prodotto",
    program: "Programma",
    backgroundOperation: "Funzionamento in background",
    backgroundOperationHint:
      "Mantieni disponibili Companion, l'accesso all'host e il monitoraggio dell'utilizzo di Bambu quando la finestra principale viene chiusa.",
    backgroundOperationLoading:
      "Caricamento delle impostazioni per il funzionamento in background…",
    backgroundOperationSaving:
      "Salvataggio delle impostazioni per il funzionamento in background…",
    backgroundTrayUnavailable:
      "L'icona della barra dei menu o dell'area di notifica non è disponibile in questa sessione. La chiusura della finestra terminerà il programma.",
    backgroundLaunchUnavailable:
      "L'avvio all'accesso non è disponibile in questa sessione. Questo non influisce sull'impostazione separata che mantiene il programma in esecuzione alla chiusura della finestra.",
    backgroundTrayOpen: "Apri Filament Manager",
    backgroundTrayQuit: "Esci da Filament Manager",
    continueInBackground: "Continua l'esecuzione quando chiudo la finestra",
    continueInBackgroundHint:
      "La finestra viene nascosta nella barra dei menu o nell'area di notifica. Apri il menu dell'icona quando vuoi terminare il programma.",
    launchAtLogin: "Avvia in background quando accedo",
    launchAtLoginHint:
      "Si avvia nascosto per questo account utente. Se l'icona della barra dei menu o dell'area di notifica non è disponibile, viene aperta la finestra.",
    backgroundMoveToApplicationsError:
      "Sposta Filament Manager in Applicazioni prima di abilitare l'avvio all'accesso.",
    backgroundOperationLoadError:
      "Non è stato possibile caricare le impostazioni per il funzionamento in background.",
    backgroundMacosApprovalRequired:
      "macOS richiede la tua autorizzazione. Apri Impostazioni di Sistema > Generali > Elementi login, consenti Filament Manager in Attività delle app in background e riprova.",
    backgroundOperationUpdateError:
      "Non è stato possibile aggiornare le impostazioni per il funzionamento in background.",
    backgroundOperationRetry: "Riprova",
    reactivated: "riattivato",
    reconfigure: "Riconfigurare",
    refreshCurrentVendor: "Aggiorna il catalogo del fornitore corrente",
    refreshSelectedMaterials: "Aggiorna il materiale selezionato",
    remaining: "rimanente",
    removed: "RIMOSSO",
    removedPrinter: "Stampante rimossa",
    resetApp: "Reimposta i dati dell'app",
    resetAppList1:
      "Cancella le bobine di inventario e la cronologia del ciclo di vita delle bobine.",
    resetAppList2:
      "Cancella le mappature della stampante, le statistiche di stampa, la lista dei desideri e le sessioni del browser associate a LAN attendibili.",
    resetAppList3:
      "Mantiene le voci del catalogo principale e i dati dei campioni.",
    resetCatalogs: "Catalogo delle riparazioni",
    resetCatalogsHint:
      "Ripristina il catalogo dei filamenti in bundle, conserva le voci storiche dei fornitori e rimuove solo le righe del catalogo senza seed inutilizzate.",
    resetCatalogsList1:
      "Mantiene il catalogo dei semi in bundle e le voci collegate all'inventario o alla lista dei desideri.",
    resetCatalogsList2:
      "Rimuove solo le voci di catalogo senza seed inutilizzate.",
    resetCatalogsList3:
      "Reimporta le voci seed mancanti e ripara i metadati del catalogo.",
    resetDone: "Reimpostazione dei dati dell'app completata.",
    resetHint:
      "Il ripristino dell'app cancella l'inventario, la cronologia delle statistiche, le assegnazioni delle stampanti, la lista dei desideri e i browser associati a LAN attendibili.",
    resetSectionTitle: "Riparazione e pulizia",
    runFullVendorAudit: "Trova materiali disponibili",
    saveReconfigure: "Salva modifiche",
    selectPrinterModel: "Seleziona il modello della stampante",
    showObservedDetails: "Mostra i dettagli osservati e acquisisci",
    skipped: "saltato",
    slotsPerAms: "Slot per AMS",
    slotsPerUnit: "Slots per unità multimateriale",
    sourceCode: "Codice sorgente",
    subtitle:
      "Gestisci l'accesso al browser, le stampanti, gli aggiornamenti del catalogo e la manutenzione.",
    swatchBulkDone: "Aggiornamento collettivo di Swatch completato",
    swatchBulkNoneUpdated:
      "Nessun campione mancante visibile può essere compilato automaticamente.",
    swatchColorPicker: "Raccoglitore",
    swatchEditedUnsaved: "Modificato · non salvato",
    swatchInvalid: "Valore non valido",
    swatchInvalidHint: "Utilizza #RGB, #RRGGBB, gradient(...) o multi(...).",
    swatchQuality: "Qualità del campione",
    swatchQualityHelp:
      "Controlla qui i campioni mancanti, quindi salva le correzioni manuali o compila l'elenco visibile in blocco.",
    swatchSaved: "Campione salvato",
    swatchSuggestedUnsaved: "Consigliato · non salvato",
    swatchValue: "Valore del campione",
    swatchVendorFilter: "Filtra per fornitore",
    tabCatalog: "Catalogo filamenti",
    tabCompanion: "Accesso al browser",
    tabGeneral: "Generale",
    tabLibrary: "Biblioteca e app web",
    tabMaintenance: "Manutenzione del programma",
    tabPrinters: "Stampanti 3D",
    tabSwatch: "Qualità del campione",
    themeSetTo: "Modalità tema impostata su",
    toolheadGroups: "Gruppi di teste portautensili",
    toolheads: "Teste portautensili",
    totalCatalog: "Catalogare",
    trustedLanActive: "Attivo",
    trustedLanAllBrowsersRevoked:
      "Tutti i client LAN attendibili sono stati revocati.",
    trustedLanAuth: "Aut",
    trustedLanAuthHint:
      "Associazione per client con cookie, rinnovo e controlli CSRF.",
    trustedLanAuthorized: "Autorizzato",
    trustedLanAuthPairing: "Associazione per client",
    trustedLanBindBody:
      "Si lega a un'interfaccia privata esplicita. Mai 0.0.0.0.",
    trustedLanBindTitle: "Solo legato all'interfaccia",
    trustedLanBrowserPairedDetected: "Nuovo client associato connesso.",
    trustedLanBrowserRevoked: "Trusted-LAN client revocato.",
    trustedLanBrowsersBody:
      "Revoca un client per interrompere i rinnovi e chiudere le sessioni correnti.",
    trustedLanBrowsersEmpty:
      "Nessun client LAN attendibile è stato ancora associato.",
    trustedLanBrowsersTitle: "Client accoppiati",
    trustedLanBrowserWaiting: "In attesa del primo rinnovo",
    trustedLanCancelRevokeAction: "Annulla",
    trustedLanCancelRevokeAllAria:
      "Annulla la revoca dell'accesso per tutti i client autorizzati",
    trustedLanCancelRevokeBrowserAria:
      "Annulla la revoca dell'accesso al client per {name}",
    trustedLanCloseNetworkEditor: "Chiudi editore",
    trustedLanCompactNetworkHint:
      "L'app Web viene eseguita su un'interfaccia LAN privata selezionata. Apri i dettagli della rete solo quando ne hai bisogno.",
    trustedLanConfigBody:
      "Scegli l'interfaccia privata e la porta che l'app Web dovrà utilizzare.",
    trustedLanConfigSaved: "Trusted-LAN companion impostazioni salvate.",
    trustedLanConfigTitle: "Rete",
    trustedLanConfirmRevokeAction: "Conferma revoca",
    trustedLanConfirmRevokeAll:
      "Revoca l'accesso per tutti i client autorizzati ({count})? Le loro sessioni correnti verranno chiuse e ogni client dovrà essere nuovamente associato.",
    trustedLanConfirmRevokeAllAction: "Conferma revoca tutto",
    trustedLanConfirmRevokeAllAria:
      "Conferma la revoca dell'accesso per tutti i client autorizzati",
    trustedLanConfirmRevokeBrowser:
      "Revocare l'accesso per {name}? Le sue sessioni correnti verranno chiuse e il client dovrà essere nuovamente associato.",
    trustedLanConfirmRevokeBrowserAria:
      "Conferma la revoca dell'accesso al client per {name}",
    trustedLanCopyPairing: "Copia il collegamento di accoppiamento",
    trustedLanCreateAnotherPairing: "Crea un altro collegamento",
    trustedLanCreatePairing: "Crea collegamento di accoppiamento",
    trustedLanDisabledInfo: "Il server dell'app Web è disattivato.",
    trustedLanEditNetwork: "Modifica rete",
    trustedLanEnabledInfo: "Server dell'app Web attivato.",
    trustedLanEnabledPendingInfo:
      "Il server dell'app Web è in fase di avvio. Aggiorna lo stato se richiede un momento.",
    trustedLanEnableLabel:
      "Abilita l'accesso al client LAN attendibile sull'interfaccia selezionata",
    trustedLanHelp:
      "Attiva l'accesso al client su un'interfaccia LAN privata. L'app desktop mantiene il controllo.",
    trustedLanHideNetwork: "Nascondi rete",
    trustedLanHideNetworkDetails: "Nascondi i dettagli della rete",
    trustedLanHideNetworkSummary: "Nascondi rete",
    trustedLanHideRevoked: "Nascondi {count} revocato",
    trustedLanInterface: "Interfaccia selezionata",
    trustedLanInterfaceHintDisabled:
      "Nessuna interfaccia LAN è esposta mentre la modalità LAN attendibile è disabilitata.",
    trustedLanInterfaceHintEnabled:
      "Si associa a una sola interfaccia privata.",
    trustedLanInterfaceNotSelected: "Non selezionato",
    trustedLanInterfaceSelect: "Interfaccia privata",
    trustedLanLastSeen: "Visto l'ultima volta",
    trustedLanLatestPairing: "Ultimo collegamento di accoppiamento",
    trustedLanNetworkDetails: "Dettagli della rete",
    trustedLanNetworkInterface: "Interfaccia di rete (IP)",
    trustedLanNetworkSaved: "Impostazioni di rete dell'app Web salvate.",
    trustedLanNoActiveBrowsers: "Nessun client autorizzato al momento.",
    trustedLanNoInterfaces: "Nessuna interfaccia IPv4 privata rilevata",
    trustedLanOrigin: "Origine",
    trustedLanPairedAt: "Accoppiato",
    trustedLanPairingBody:
      "Crea un link monouso per un browser o un client desktop.",
    trustedLanPairingCopied:
      "Collegamento di accoppiamento Trusted-LAN copiato.",
    trustedLanPairingCreated:
      "Collegamento di accoppiamento Trusted-LAN creato e copiato.",
    trustedLanPairingEmpty:
      "Crea un collegamento di abbinamento per mostrarlo qui.",
    trustedLanPairingEmptyState:
      "Crea un collegamento di accoppiamento quando desideri aprire l'app Web su un altro dispositivo.",
    trustedLanPairingExpiresAt: "Scade alle",
    trustedLanPairingLabelEmpty: "Nessuna etichetta",
    trustedLanPairingLabelHint:
      "Opzionale. Ciò aiuta l'elenco dei client associati a rimanere leggibile in seguito.",
    trustedLanPairingLabelInput: "Nome del client",
    trustedLanPairingLabelMeta: "Navigatore",
    trustedLanPairingLabelPlaceholder:
      "iPad Safari, telefono in cucina, MacBook in officina...",
    trustedLanPairingNoteBody:
      "Nell’app desktop, scegli Client in Libreria e app web e incolla il link. Per l’app web, apri il link o scansiona il QR nel browser da associare.",
    trustedLanPairingNoteTitle: "Associa client",
    trustedLanPairingQrAlt: "Trusted-LAN abbinamento QR",
    trustedLanPairingQrHint:
      "Crea un collegamento di abbinamento per generare un'anteprima QR.",
    trustedLanPairingQrLoading: "Creazione dell'anteprima di QR...",
    trustedLanPairingQrScanBody:
      "Esegui la scansione con il browser che desideri associare. Il collegamento rimane di breve durata e monouso.",
    trustedLanPairingQrScanTitle:
      "Esegui la scansione dal browser che desideri associare",
    trustedLanPairingQrTitle: "Associazione QR",
    trustedLanPairingQrUnavailable:
      "L'anteprima QR non è disponibile in questa build. Il collegamento di accoppiamento funziona ancora.",
    trustedLanPairingReady: "Collegamento di accoppiamento pronto",
    trustedLanPairingTitle: "Associa client",
    trustedLanPort: "Porta",
    trustedLanPortHint:
      "Mantieni la porta stabile in modo che i collegamenti di accoppiamento rimangano prevedibili.",
    trustedLanPortInput: "Porta dell'ascoltatore",
    trustedLanQuickToggleDisabledHint:
      "Non è ancora disponibile alcuna interfaccia LAN privata.",
    trustedLanQuickToggleHint:
      "Funziona solo sull'interfaccia privata selezionata.",
    trustedLanRecentlyActive: "Attivo di recente",
    trustedLanRefreshStatus: "Aggiorna stato",
    trustedLanRevoke: "Revocare",
    trustedLanRevokeAll: "Revocare tutto",
    trustedLanRevokeAllAria:
      "Revoca l'accesso per tutti i client autorizzati {count}",
    trustedLanRevokeAllWithCount: "Revoca tutto ({count})",
    trustedLanRevokeBrowserAria: "Revoca l'accesso al client per {name}",
    trustedLanRevoked: "Revocato",
    trustedLanRevokedHistory: "Storia revocata",
    trustedLanRevokedHistoryBody:
      "Tienilo nascosto a meno che non sia necessario controllare l'accesso ai client meno recenti.",
    trustedLanSave: "Salva rete",
    trustedLanServerControl: "Controllo del server",
    trustedLanServerTitle: "Server dell'applicazione Web",
    trustedLanShellUrl: "LANURL",
    trustedLanStableAddress: "Indirizzo locale stabile",
    trustedLanDirectAddress: "Indirizzo diretto attuale",
    trustedLanStableAddressUnavailable:
      "Non disponibile finché il nome locale stabile non è attivo",
    trustedLanDirectAddressHint:
      "Indirizzo di diagnostica per l'IP attualmente selezionato. Può cambiare se la rete non riserva un indirizzo per questo computer.",
    trustedLanLocalNameUnavailable: "Indirizzo locale stabile non disponibile",
    trustedLanLocalNameUnavailableHint:
      "L'app web è in esecuzione sull'IP attuale, ma l'associazione e i link QR permanenti restano disattivati finché l'indirizzo locale stabile non è disponibile.",
    trustedLanShowNetwork: "Mostra rete",
    trustedLanShowRevoked: "Mostra {count} revocato",
    trustedLanStartingInfo: "Avvio del server dell'app Web...",
    trustedLanStateChecking: "Controllo",
    trustedLanStateLive: "Vivere",
    trustedLanStateNeedsAttention: "Controllo",
    trustedLanStateOff: "Spento",
    trustedLanStatus: "Stato Trusted-LAN",
    trustedLanStatusDisabled: "Disabilitato per impostazione predefinita",
    trustedLanStatusHintDisabled:
      "L'app Web rimane disattivata finché non la attivi qui.",
    trustedLanStatusHintEnabled:
      "Il server è abilitato e rimane legato a un'interfaccia privata selezionata.",
    trustedLanStatusHintRunning:
      "Il server dell'app Web è attivo sull'interfaccia privata selezionata.",
    trustedLanStatusStarting: "Di partenza...",
    trustedLanTitle: "Trusted-LAN accesso al client",
    trustedLanToggleBusy: "Risparmio...",
    trustedLanToggleOff: "Spegnere",
    trustedLanToggleOn: "Accendi",
    trustedLanUnnamedBrowser: "Client accoppiato",
    trustedLanUrlHintDisabled:
      "Nessuna LAN URL viene esposta mentre la modalità LAN attendibile rimane disabilitata.",
    trustedLanUrlHintEnabled:
      "Utilizza esattamente questo URL per l'accoppiamento sulla tua rete affidabile.",
    trustedLanUrlUnavailable:
      "Non disponibile finché non viene abilitata la modalità LAN attendibile",
    trustedLanWarningBody:
      "Usalo solo su una rete di cui ti fidi. L'accoppiamento protegge l'accesso, ma chiunque su quella rete può comunque leggere il traffico.",
    trustedLanWarningTitle: "Il traffico Trusted-LAN non è crittografato",
    trustedLanWebappPort: "Porta dell'app Web",
    updated: "aggiornato",
    updatedPrinter: "Stampante aggiornata",
    updatingSwatches: "Aggiornamento dei campioni...",
    versionedHelpUnavailable: "La guida per questa versione non è disponibile finché non viene identificata una versione pubblicata dell’app.",
    userManual: "Manuale utente",
    validateBackup: "Convalida il file di backup",
    validationExtraTables: "Tavoli aggiuntivi",
    validationFormat: "Formato",
    validationMissingTables: "Tabelle mancanti",
    validationRows: "Righe",
    validationStatusOk: "Pienamente compatibile",
    validationStatusWarn: "Ha avvisi",
    validationTables: "Tabelle",
    vendors: "Venditori",
    version: "Versione",
    viewLicense: "Visualizza licenza",
    viewNotices: "Avvisi",
    visibleMissing: "Visibile mancante",
  },
  statistics: {
    "analysisViews": "Viste delle statistiche",
    "viewConsumption": "Consumo",
    "viewValue": "Valore del magazzino",
    "recordedMaterialConsumption": "Consumo di materiale registrato",
    "materialsUsed": "Materiali utilizzati",
    "materialBreakdownHint": "Consumo registrato per materiale nel periodo selezionato. I segmenti delle barre mantengono i colori dei filamenti registrati.",
    "noPeriodConsumption": "Nessun consumo di materiale registrato in questo periodo.",
    "consumptionDataDetails": "Dati e limitazioni",
    "consumptionDataHint": "Include i lavori collegati alle stampanti e le sessioni Bambu Live registrati. Sono escluse le rettifiche di magazzino e le stampe non registrate. Le categorie di proprietà restano separate nei dettagli.",
    "ownershipDetails": "Proprietà e dettagli del magazzino",
    "loanUsageDetails": "Consumo dei prestiti · tutta l’attività registrata",
    "showForecast": "Mostra previsione di consumo · ultimi 30 giorni",
    "valueCostCalculationDetails": "Calcolo e copertura dei dati",
    "materialCostDetails": "Costo del materiale nel periodo selezionato",
    acrossPrinters: "Su tutte le stampanti",
    activeAms: "Slot attivi caricati",
    activeSlotsDetailTitle: "Slot attivi caricati",
    allTime: "Tutto il tempo",
    assignedSlots: "Slots con bobine assegnate",
    borrowedInInUse: "Ricevute da altri assegnate",
    borrowedInLowStock: "Ricevute da altri con scorte basse",
    borrowedInOnHand: "Ricevute da altri disponibili",
    borrowedInPrintUsage30d: "Consumo di stampa registrato · ricevute da altri",
    borrowedInShort: "Entrata",
    borrowerBreakdownHint: "Totali del prestito sui rulli attivi e completati.",
    borrowerUsage: "Utilizzo del prestito per persona",
    borrowerUsageByFilament: "Utilizzo del prestito per filamento",
    borrowerUsageHint:
      "Apri un mutuatario per vedere quali filamenti costituiscono il loro utilizzo in prestito.",
    clientHostBreakdownOnly:
      "La ripartizione dettagliata del filamento è attualmente disponibile sul dispositivo host.",
    clientReadOnlyCached:
      "Host non è disponibile. Mostra l'ultima istantanea delle statistiche memorizzate nella cache.",
    clientReadOnlyOffline:
      "Host non è disponibile e non è ancora disponibile alcuno snapshot delle statistiche memorizzate nella cache.",
    clientReadOnlyUpdated: "Aggiornato",
    completed: "Completato",
    consumptionByFilament: "Consumo per filamento",
    currentSnapshot: "Istantanea corrente",
    desktopOnly:
      "Le statistiche sono disponibili nella build dell'app desktop.",
    periodTitle: "Periodo del rapporto",
    periodCustom: "Intervallo personalizzato",
    periodStart: "Data di inizio",
    periodEnd: "Data di fine",
    periodApply: "Applica intervallo",
    periodDateRequired: "Scegli sia una data di inizio sia una data di fine.",
    periodDateInvalid: "Inserisci date di calendario valide.",
    periodOrderInvalid: "La data di fine deve essere uguale o successiva alla data di inizio.",
    periodDetailsUnavailable: "I totali e i dettagli di filamento o stampante per il periodo selezionato non sono disponibili in questa istantanea dell’host. Aggiorna o riconnetti l’host.",
    error: {
      load: "Impossibile caricare le statistiche.",
      loadBorrowerBreakdown:
        "Impossibile caricare la ripartizione del mutuatario.",
      loadFilamentBreakdown: "Impossibile caricare la rottura del filamento.",
      loadInboundBreakdown:
        "Impossibile caricare la suddivisione del proprietario.",
    },
    failedJobs: "Lavori non riusciti",
    failedJobsDetailTitle: "Lavori non riusciti per stampante",
    failureRate: "Tasso di fallimento",
    filteredResultCount:
      "{visible} / {total, plural, one {# risultato} other {# risultati}}",
    filterMaterial: "Materiale",
    filterVendor: "Venditore",
    inboundBreakdownHint:
      "Totali presi in prestito sui rulli attivi e completati.",
    inboundUsage: "Utilizzo preso in prestito dal proprietario",
    inboundUsageByFilament: "Utilizzo preso in prestito dal filamento",
    inboundUsageHint:
      "Apri un proprietario per vedere quali filamenti presi in prestito costituiscono il loro utilizzo.",
    lentOutShort: "Uscita",
    linkedActivity: "Attività collegata alla stampante",
    loadingBorrowerBreakdown: "Caricamento dettaglio mutuatario...",
    loadingFilamentBreakdown: "Caricamento della rottura del filamento...",
    loadingInboundBreakdown: "Caricamento dettaglio proprietario...",
    loadingInboundUsage: "Caricamento utilizzo preso in prestito...",
    loadingLoan: "Caricamento utilizzo del prestito...",
    loadingPrinter: "Caricamento utilizzo stampante...",
    loansShort: "Prestiti",
    loggedJobs: "Lavori registrati",
    loggedJobsDetailTitle: "Lavori registrati per stampante",
    noActiveSlotFilterMatch:
      "Nessuno slot caricato corrisponde al filtro di proprietà corrente.",
    noActiveSlotsBreakdown: "Nessuno slot caricato al momento.",
    noBorrowedInActivity:
      "Nessuna azione presa in prestito da altri o utilizzo registrato",
    noBorrowerBreakdown: "Nessun utilizzo del mutuatario ancora registrato.",
    noBorrowerFilterMatch: "Nessuna riga corrisponde ai filtri attuali.",
    noFailedJobsBreakdown: "Nessun lavoro non riuscito registrato.",
    noFilamentBreakdown:
      "Nessun consumo di filamento è stato ancora registrato.",
    noFilamentFilterMatch: "Nessuna riga corrisponde ai filtri attuali.",
    noInboundBreakdown:
      "Nessun utilizzo preso in prestito dal proprietario ancora registrato.",
    noInboundUsage: "Nessun utilizzo preso in prestito ancora registrato.",
    noLoanUsage: "Nessun utilizzo del prestito ancora registrato.",
    noLoggedJobsBreakdown: "Nessun lavoro ancora registrato.",
    noPrinterActivity: "Nessuna attività della stampante ancora disponibile.",
    ownedInUse: "Proprie assegnate",
    ownedLowStock: "Proprie con scorte basse",
    ownedOnHand: "Proprie disponibili",
    ownedPrintUsage30d: "Consumo di stampa registrato · proprie",
    ownershipSnapshot: "Istantanea della proprietà",
    "ownershipSnapshotHint": "Le scorte proprie e quelle prese in prestito sono mostrate separatamente. Le scorte rappresentano la situazione attuale; il consumo registrato segue il periodo selezionato.",
    perPrinter: "Consumo per stampante",
    perPrinterHint:
      "Apri una stampante per vedere il consumo di filamenti raggruppato per materiale.",
    printerCount: "{count, plural, one {# stampante} other {# stampanti}}",
    printerCountMany: "stampanti",
    printerCountOne: "stampante",
    resetFilters: "Reimposta i filtri",
    resultCount: "{count, plural, one {# risultato} other {# risultati}}",
    resultCountMany: "risultati",
    resultCountOne: "risultato",
    searchBorrowerFilamentPlaceholder: "Cerca filamento, colore o fornitore",
    searchFilamentPlaceholder:
      "Cerca filamento, colore, fornitore o proprietario",
    sortJobsDesc: "Più lavori",
    sortNameAsc: "Nome (A-Z)",
    sortUsedAsc: "Meno usato",
    sortUsedDesc: "Il più utilizzato",
    "subtitle": "Comprendi il consumo registrato e pianifica il magazzino.",
    totalConsumption: "Consumo totale",
    forecastUnavailable: "Dati di utilizzo insufficienti",
    forecastDays: "{count, plural, one {# giorno} other {# giorni}}",
    consumptionForecast: "Previsione dei consumi",
    consumptionForecastHint:
      "Una stima deterministica basata sulle scorte proprie e sull’utilizzo registrato del proprio filamento negli ultimi 30 giorni.",
    forecastDataThrough: "Dati fino al {date}",
    forecastOwnedStock: "Scorte proprie incluse",
    forecastUsageBasis: "Utilizzo registrato · 30 giorni",
    forecastCoverage: "Copertura stimata",
    forecastDepletion: "Possibile esaurimento",
    forecastNext30Days: "Utilizzo stimato · prossimi 30 giorni",
    forecastRemaining30Days: "Scorte stimate dopo 30 giorni",
    forecastDailyAverage: "Utilizzo giornaliero ipotizzato",
    forecastSpoolsIncluded: "Bobine proprie incluse",
    forecastNeedsUsage:
      "Registra l’utilizzo del filamento di proprietà prima di poter stimare una data di esaurimento.",
    forecastAssumptions:
      "Ipotesi: l’utilizzo giornaliero rimane pari alla media degli ultimi 30 giorni. Sono escluse le bobine ricevute in prestito, vuote, perse e rimosse. Questa previsione è solo informativa e non crea mai ordini automaticamente.",
    valueCost: "Valore e costo",
    valueCostTitle: "Valore dell’inventario e costo del materiale",
    "valueCostHint": "Basato sui prezzi di acquisto registrati. I prezzi mancanti restano visibili e le valute rimangono separate.",
    valueCostLoading: "Caricamento dei dati di valore e costo...",
    valueCostHostUpgrade:
      "Questo host è precedente alla rendicontazione di valore e costo. Aggiorna l’host per vedere totali attendibili separati per valuta e i dettagli di tracciabilità.",
    valueCostUnavailable:
      "I dati di valore e costo non sono disponibili per questo periodo di rendicontazione.",
    inventoryValue: "Valore dell’inventario",
    inventoryValueHint:
      "Valore attuale delle bobine attive, basato sul peso rimanente e sul prezzo di acquisto registrato.",
    materialCost: "Costo del materiale",
    materialCostHint:
      "Costo dell’utilizzo di materiale registrato nel periodo di rendicontazione selezionato.",
    valueCostCurrencySeparate: "Tenuto separato per valuta",
    valueCostOwned: "Di proprietà",
    valueCostBorrowedIn: "Ricevuto in prestito",
    valueCostNoValuedRows: "Nessuna riga valorizzata",
    valueCostNoMonetaryTotals:
      "Non è possibile mostrare un totale monetario finché non vengono aggiunti i dati di acquisto mancanti.",
    valueCostCoverage: "Copertura dei dati",
    valueCostCoverageRows: "{valued} righe valorizzate su {total}",
    valueCostNoApplicableRows: "Nessuna riga applicabile",
    valueCostCoveredWeight: "Peso noto valorizzato",
    valueCostUnvaluedRows: "Righe senza valore",
    valueCostWeightUnavailable: "peso non disponibile",
    valueCostUnknownWeightHint:
      "Il peso mancante o non valido è escluso dalla copertura del peso e non viene conteggiato come zero.",
    valueCostMissingData: "Perché mancano dati",
    valueCostMissingReasonCount: "{rows} righe · {grams}",
    openFilamentDefaults: "Apri standard del filamento",
    valueCostCompleteCoverage: "Tutte le righe applicabili sono valorizzate.",
    valueCostInventoryTrace: "Traccia il valore dell’inventario",
    valueCostUsageTrace: "Traccia il costo del materiale",
    valueCostTraceCount:
      "Visualizzate {shown} delle {returned} righe di tracciabilità disponibili ({total} totali).",
    valueCostTraceTruncated:
      "La tracciabilità è limitata per motivi di prestazioni. Totali e copertura includono comunque tutte le righe applicabili.",
    valueCostNoTraceRows: "Non sono disponibili righe di tracciabilità.",
    valueCostShowMoreTrace: "Mostra altre righe di tracciabilità",
    valueCostRemaining: "Rimanente",
    valueCostUsed: "Utilizzato",
    valueCostInitialWeight: "Peso iniziale",
    valueCostPurchasePrice: "Prezzo di acquisto",
    valueCostNotRecorded: "Non registrato",
    valueCostNotValued: "Non valorizzato",
    valueCostSpoolUnavailable: "Bobina non disponibile",
    valueCostCurrencyMissingShort: "valuta mancante",
    valueCostSourceLive: "Monitoraggio live",
    valueCostSourceManual: "Lavoro manuale",
    valueCostStatusFailed: "Non riuscito",
    valueCostPrinterReference: "Riferimento stampante",
    valueCostSpoolReference: "Riferimento bobina",
    valueCostUsageReference: "Riferimento utilizzo",
    valueCostReasonSpoolMissing: "La bobina indicata non è presente",
    valueCostReasonRemainingWeightMissing: "Manca il peso rimanente",
    valueCostReasonRemainingWeightInvalid: "Il peso rimanente non è valido",
    valueCostReasonUsedWeightMissing: "Manca il peso utilizzato",
    valueCostReasonUsedWeightInvalid: "Il peso utilizzato non è valido",
    valueCostReasonMissingInitialWeight: "Manca il peso iniziale",
    valueCostReasonInvalidInitialWeight: "Il peso iniziale deve essere maggiore di zero",
    valueCostReasonMissingPrice: "Manca il prezzo di acquisto",
    valueCostReasonInvalidPrice: "Il prezzo di acquisto non è valido",
    valueCostReasonMissingCurrency: "Manca la valuta di acquisto",
    valueCostReasonInvalidCurrency: "La valuta di acquisto non è valida",
    valueCostReasonCalculationInvalid: "Impossibile calcolare il valore",
    viewDetails: "Visualizza i dettagli",
  },
  vendor: {
    bambu: "Bambu",
    esun: "eSUN",
    generic: "Generico",
  },
  wishlist: {
    addMissingFilamentManual: "Manca il filamento? Aggiungilo manualmente",
    catalog: "catalogare",
    colorName: "Nome del colore",
    confirmRemoveAction: "Conferma la rimozione",
    confirmRemoveHint:
      "Ciò rimuove la voce della coda. Le bobine di inventario esistenti non sono interessate.",
    receivePurchase: "Ricevi acquisto",
    receiptComplete: "Ricevuto: {count} × {item}. Rimanente: {remaining}.",
    receivedQuantity: "Quantità ricevuta",
    receiveQuantity:
      "{count, plural, one {Ricevi # bobina} other {Ricevi # bobine}}",
    confirmRemoveTapAgain:
      "Fai di nuovo clic su Rimuovi per confermare l'eliminazione di questa voce della lista dei desideri.",
    confirmRemoveTitle: "Rimuovere {name} dalla coda di acquisto?",
    elapsed: "Trascorso",
    empty: "Nessun articolo nella lista dei desideri ancora.",
    error: {
      add: "Impossibile aggiungere l'elemento alla lista dei desideri.",
      delete: "Impossibile eliminare l'elemento dalla lista dei desideri.",
      invalidSelection:
        "Scegli una configurazione di filamento valida prima di aggiungerla alla lista dei desideri.",
      loadCatalog: "Impossibile caricare il catalogo principale.",
      refreshBambu: "Aggiornamento del catalogo non riuscito.",
      refreshEsun: "Aggiornamento del catalogo eSUN non riuscito.",
      updateStatus: "Impossibile aggiornare lo stato della lista dei desideri.",
      zeroBambu:
        "Aggiornamento completato con 0 righe importate. Il negozio potrebbe avere una tariffa limitata o modificata.",
      zeroEsun:
        "Aggiornamento eSUN completato con 0 righe importate. Il formato del negozio potrebbe essere cambiato.",
    },
    filamentName: "Nome del filamento",
    hexOptional: "Colore campione (facoltativo)",
    itemStatusGroup: "Stato per {name}",
    loading: "Caricamento lista dei desideri...",
    materialPlaceholder: "Materiale (ad esempio PLA)",
    noneFiltered: "Nessun elemento corrisponde al filtro di stato selezionato.",
    noRefreshOutput: "Nessun output di aggiornamento ancora disponibile.",
    noSearchResults:
      "Nessun elemento della lista dei desideri corrisponde a questa ricerca.",
    phase: "Fase",
    qty: "Qtà",
    refreshing: "Rinfrescante",
    refreshLog: "aggiornare il registro",
    refreshPreparing: "Preparazione aggiornamento catalogo...",
    refreshPreparingBambu:
      "Preparazione dell'aggiornamento del catalogo Bambu in corso...",
    refreshPreparingEsun:
      "Preparazione aggiornamento catalogo eSUN in corso...",
    resultCount: "{count, plural, one {# elemento} other {# elementi}}",
    resultCountMany: "elementi",
    resultCountOne: "articolo",
    searchBambu: "Cerca il codice materiale/colore o filamento Bambu",
    searchEsun: "Cerca materiale/colore eSUN",
    searchQueueLabel: "Cerca coda di acquisto",
    searchQueuePlaceholder: "Cerca per nome, colore o fornitore",
    statusFilter: "Filtro sullo stato della lista dei desideri",
    statusOnOrder: "Ordinato",
    statusReceived: "Ricevuto",
    statusWishlist: "Lista dei desideri",
    vendor: "Venditore",
    vendorPlaceholder: "Fornitore (ad esempio generico, eSUN)",
    viewRefreshLog: "Visualizza il registro degli aggiornamenti",
  },
};

export default itITDictionary;
