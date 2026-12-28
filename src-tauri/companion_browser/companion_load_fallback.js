// Runs as a classic script so it still works when the module graph does not
// load. It must stay free of imports. The copy repeats `errors.internal` and
// `shell.refresh` from the locale catalogs, and the test keeps them in step.
(() => {
  const MESSAGES = {
    en: ["Something went wrong. Try again.", "Refresh"],
    nb: ["Noe gikk galt. Prøv igjen.", "Oppdater"],
    de: ["Ein Fehler ist aufgetreten. Versuche es erneut.", "Aktualisieren"],
    fr: ["Une erreur est survenue. Réessayez.", "Actualiser"],
    es: ["Algo salió mal. Inténtalo de nuevo.", "Actualizar"],
    "pt-br": ["Algo deu errado. Tente novamente.", "Atualizar"],
    it: ["Qualcosa è andato storto. Riprova.", "Aggiorna"],
    pl: ["Coś poszło nie tak. Spróbuj ponownie.", "Odśwież"],
    nl: ["Er is iets misgegaan. Probeer het opnieuw.", "Vernieuwen"],
    cs: ["Něco se pokazilo. Zkuste to znovu.", "Obnovit"],
    zh: ["出了点问题。再试一次。", "刷新"],
    ja: ["何か問題が発生しました。もう一度やり直してください。", "リフレッシュ"],
    ko: ["문제가 발생했습니다. 다시 시도해 보세요.", "새로 고치다"],
    "zh-tw": ["出了點問題。再試一次。", "重新整理"],
    tr: ["Bir şeyler ters gitti. Tekrar deneyin.", "Yenile"],
    uk: ["Щось пішло не так. Спробуйте знову.", "Оновити"],
    ru: ["Что-то пошло не так. Попробуйте еще раз.", "Обновить"],
    hu: ["Valami elromlott. Próbáld újra.", "Frissítés"],
    sv: ["Något gick fel. Försök igen.", "Uppdatera"],
    da: ["Noget gik galt. Prøv igen.", "Opdater"],
    fi: ["Jotain meni pieleen. Yritä uudelleen.", "Päivitä"],
  };
  const ALIASES = { no: "nb", "zh-hant": "zh-tw" };

  function messageLanguage(value) {
    const tag = String(value ?? "").trim().toLowerCase().replaceAll("_", "-");
    return [tag, tag.split("-")[0]]
      .map((candidate) => ALIASES[candidate] ?? candidate)
      .find((candidate) => Object.hasOwn(MESSAGES, candidate));
  }

  function preferredLanguage() {
    let stored = null;
    try {
      stored = window.localStorage.getItem("bfm-companion-locale");
    } catch {
      // Browser storage is optional.
    }
    for (const value of [stored, ...(navigator.languages ?? []), navigator.language]) {
      const language = messageLanguage(value);
      if (language) return language;
    }
    return "en";
  }

  function showFallback() {
    const root = document.getElementById("app");
    if (!root || root.childElementCount > 0) return;
    const language = preferredLanguage();
    const [message, action] = MESSAGES[language];

    const shell = document.createElement("main");
    shell.className = "companion-shell";
    shell.lang = language;
    const frame = document.createElement("div");
    frame.className = "companion-frame pairing-frame";
    const card = document.createElement("section");
    card.className = "hero-card pairing-card access-recovery";
    card.setAttribute("role", "alert");
    const copy = document.createElement("p");
    copy.textContent = message;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "primary-button";
    button.textContent = action;
    button.addEventListener("click", () => window.location.reload());
    card.append(copy, button);
    frame.append(card);
    shell.append(frame);
    root.append(shell);
  }

  // A module that cannot be fetched reports on its script element. Resource
  // errors do not bubble, so listen while the event is captured.
  window.addEventListener(
    "error",
    (event) => {
      if (event.target?.tagName === "SCRIPT" && event.target.type === "module") {
        showFallback();
      }
    },
    true,
  );
})();
