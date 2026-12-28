import { ContentState } from "./feedback_content";
import { intlLocaleFor } from "../../../src-tauri/companion_browser/supported_locales.js";
import type { LoanPickerPage } from "../lib/tauri_loan_client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppModal } from "./app_modal";
import {
  inventoryModalOverlayClassName,
  inventoryTwoColumnModalGridClassName,
  inventoryWideModalPanelClassName,
} from "./inventory_modal_chrome";
import { modalFormInputClassName } from "./form_control_class";
import { MissingTareNotice } from "./missing_tare_notice";
import { ModalActionButton } from "./modal_action_button";
import {
  ModalDetailGrid,
  ModalDetailItem,
  ModalBody,
  ModalFormField,
  ModalHeader,
  ModalNotice,
} from "./modal_chrome";
import { SwatchSelectionPreviewHeader } from "./swatch_selection_preview";
import { VendorBadge } from "./vendor_badge";
import {
  formatFilamentDisplayTitle,
  formatPlacementLabel,
  formatSpoolReference,
} from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { toErrorMessage } from "../lib/error_text";
import {
  inventorySwatchInsetStyle,
  inventorySwatchPanelStyle,
} from "../lib/inventory_swatch_style";
import { useResolvedTheme } from "../lib/theme_mode";
import { lendInventorySpool } from "../lib/loan_data_source";
import {
  readLoanPicker,
  type LoanableSpool,
} from "../lib/loan_out_data_source";
import {
  panelCardClassName,
  panelSubtitleClassName,
  panelTitleClassName,
} from "./loan_out_modal_styles";
import {
  formatLoanOutGrams,
  resolveLoanableSpoolTareWeight,
  toLoanedFilamentWeight,
  toMeasuredTotalWeight,
} from "../lib/loan_out_weight_model";
import { parseNonNegativeWeight } from "../lib/weight_display";
import { isTauri } from "../lib/tauri_client";
import { LoanOutCandidateList } from "./loan_out_candidate_list";
import {
  localCalendarDate,
  validateLoanExpectedReturnDate,
} from "../lib/loan_due_state";

type LoanOutModalProps = {
  open: boolean;
  onClose: () => void;
  onRetryLibrarySyncRole?: () => void;
  preferredSpoolId?: string | null;
  clientReadOnly?: boolean;
  clientHostWritePaired?: boolean;
  clientHostBaseUrl?: string | null;
  clientLibraryId?: string | null;
  clientTargetGeneration?: number | null;
  onLoanCreated?: (details: {
    spoolId: string;
    borrowerName: string;
    counterpartyContact: string | null;
    gramsOut: number;
    expectedReturnAt: string | null;
  }) => Promise<void> | void;
};

export function LoanOutModal(props: LoanOutModalProps) {
  // Each opening and host target owns its own candidates and weight draft.
  if (!props.open) return null;
  const targetKey = JSON.stringify([
    props.clientReadOnly ?? false,
    props.clientHostBaseUrl ?? null,
    props.clientLibraryId ?? null,
    props.clientTargetGeneration ?? null,
    props.preferredSpoolId ?? null,
  ]);
  return <LoanOutSession key={targetKey} {...props} />;
}

function LoanOutSession({
  open,
  onClose,
  onRetryLibrarySyncRole,
  preferredSpoolId = null,
  clientReadOnly = false,
  clientHostWritePaired = false,
  clientHostBaseUrl = null,
  clientLibraryId = null,
  clientTargetGeneration = null,
  onLoanCreated,
}: LoanOutModalProps) {
  const { locale, t } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const tauri = isTauri();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: "borrower" | "weight" | "date"; message: string } | null>(null);
  const borrowerRef = useRef<HTMLInputElement>(null);
  const weightRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);

  function showFieldError(field: "borrower" | "weight" | "date", message: string) {
    setError(null);
    setFieldError({ field, message });
    requestAnimationFrame(() => {
      const input = { borrower: borrowerRef, weight: weightRef, date: dateRef }[field].current;
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
    });
  }
  const [candidates, setCandidates] = useState<LoanableSpool[] | LoanPickerPage>([]);
  const page = Array.isArray(candidates) ? null : candidates;
  const spools = Array.isArray(candidates) ? candidates : candidates.rows;
  const [selectedSpool, setSelectedSpool] = useState<LoanableSpool | null>(null);
  const [spoolSearchQuery, setSpoolSearchQuery] = useState("");
  const [borrowerName, setBorrowerName] = useState("");
  const [counterpartyContact, setCounterpartyContact] = useState("");
  const [gramsOut, setGramsOut] = useState("");
  const [note, setNote] = useState("");
  const [expectedReturnAt, setExpectedReturnAt] = useState("");
  const reloadRequestRef = useRef(0);
  const submittingRef = useRef(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSearch = useRef(0);
  const mountedRef = useRef(false);
  const retryRoleOnClose = useRef(false);
  const candidatesReadyRef = useRef(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const today = localCalendarDate();

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; clearTimeout(searchTimer.current); };
  }, []);

  function closeUnlessSubmitting() {
    if (submittingRef.current) return;
    onClose();
    if (retryRoleOnClose.current) onRetryLibrarySyncRole?.();
  }

  const selectSpool = useCallback((spool: LoanableSpool | null) => {
    setSelectedSpool(spool);
    setGramsOut(spool?.remainingGrams != null ? String(toMeasuredTotalWeight(spool, spool.remainingGrams)) : "");
  }, []);

  const read = useCallback(async (search: string, selection: LoanableSpool | null, previous: LoanPickerPage | null, initial: boolean) => {
    if (!tauri) return;
    const requestId = ++reloadRequestRef.current;
    candidatesReadyRef.current = false;
    setLoading(true);
    setLoadFailed(false);
    setError(null);
    const options = { clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration };
    const selectedId = selection?.id ?? (initial ? preferredSpoolId : null);
    const query = { search, locale: intlLocaleFor(locale), selected_id: selectedId, offset: previous?.rows.length ?? 0 };
    try {
      let result = await readLoanPicker(options, query);
      if (reloadRequestRef.current !== requestId) return;
      const revisions = previous?.revisions;
      if (revisions && !Array.isArray(result) && result.revisions.some((value, i) => value !== revisions[i])) {
        result = await readLoanPicker(options, { ...query, offset: 0 });
        previous = null;
      }
      if (reloadRequestRef.current !== requestId) return;
      let rows: LoanableSpool[];
      let pinned: LoanableSpool | null = null;
      if (Array.isArray(result)) {
        rows = result;
        setCandidates(rows);
      } else {
        rows = previous ? [...previous.rows, ...result.rows] : result.rows;
        pinned = result.selected;
        const selected = rows.some(row => row.id === pinned?.id) ? null : pinned;
        setCandidates({ ...result, rows, selected });
      }
      const reviewed = pinned ?? rows.find(row => row.id === selectedId) ?? (initial ? rows[0] : null) ?? null;
      if (!selection || !reviewed || selection.id !== reviewed.id || selection.remainingGrams !== reviewed.remainingGrams ||
          resolveLoanableSpoolTareWeight(selection) !== resolveLoanableSpoolTareWeight(reviewed)) {
        selectSpool(reviewed);
      } else {
        // Searching or appending must preserve the user's measured weight.
        setSelectedSpool(reviewed);
      }
      candidatesReadyRef.current = true;
    } catch (loadError) {
      if (reloadRequestRef.current !== requestId) return;
      console.error(loadError);
      retryRoleOnClose.current = clientReadOnly;
      setLoadFailed(true);
      setError(t("inventory.error.loadInventory", "Failed to load inventory."));
    } finally {
      if (reloadRequestRef.current === requestId) setLoading(false);
    }
  }, [tauri, clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, preferredSpoolId, locale, selectSpool, t]);

  useEffect(() => {
    if (!open || !tauri) {
      return;
    }
    setBorrowerName("");
    setCounterpartyContact("");
    setNote("");
    setExpectedReturnAt("");
    setSpoolSearchQuery("");
    setError(null);
    void read("", null, null, true);
    return () => {
      clearTimeout(searchTimer.current);
      reloadRequestRef.current += 1;
      candidatesReadyRef.current = false;
    };
  }, [open, read, tauri]);

  function searchSpools(value: string) {
    setSpoolSearchQuery(value);
    if (!page) return; // A legacy Host supplied the complete list.
    clearTimeout(searchTimer.current);
    ++reloadRequestRef.current;
    candidatesReadyRef.current = false;
    setLoading(true);
    const search = () => {
      lastSearch.current = Date.now();
      void read(value, selectedSpool, null, false);
    };
    if (Date.now() - lastSearch.current < 150) {
      searchTimer.current = setTimeout(search, 100);
    } else {
      search();
    }
  }

  const previewTotalGrams = parseNonNegativeWeight(gramsOut);
  const selectedPlacementLabel = selectedSpool
    ? formatPlacementLabel(t, selectedSpool.location)
    : null;
  const selectedReferenceLabel = selectedSpool
    ? formatSpoolReference(selectedSpool.id)
    : null;

  async function handleSubmit() {
    if (!mountedRef.current || !tauri || !selectedSpool || loading || !candidatesReadyRef.current || submittingRef.current) {
      return;
    }
    if (clientReadOnly && (!clientHostBaseUrl || !clientLibraryId)) {
      setError(
        t(
          "inventory.clientHostUnavailable",
          "Host connection details are missing for this client device.",
        ),
      );
      return;
    }
    if (clientReadOnly && !clientHostWritePaired) {
      setError(
        t(
          "inventory.clientWriteRequiresPairing",
          "Pair this desktop client with the host before running protected sync actions.",
        ),
      );
      return;
    }
    const borrower = borrowerName.trim();
    if (!borrower) {
      showFieldError("borrower", t("inventory.error.borrowerRequired", "Borrower name is required."));
      return;
    }
    const measuredTotalGrams = parseNonNegativeWeight(gramsOut);
    if (measuredTotalGrams === null) {
      showFieldError("weight", t("inventory.error.loanGrams", "Loan grams must be zero or greater."));
      return;
    }
    const grams = toLoanedFilamentWeight(selectedSpool, measuredTotalGrams);
    const expectedReturn = validateLoanExpectedReturnDate(expectedReturnAt, today);
    if (expectedReturn.error === "INVALID") {
      showFieldError("date",
        t(
          "inventory.error.expectedReturnInvalid",
          "Choose a valid expected return date.",
        ),
      );
      return;
    }
    if (expectedReturn.error === "PAST") {
      showFieldError("date",
        t(
          "inventory.error.expectedReturnPast",
          "Expected return date cannot be before today.",
        ),
      );
      return;
    }
    setFieldError(null);
    const contact = counterpartyContact.trim() || null;

    submittingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await lendInventorySpool(
        {
          spool_id: selectedSpool.id,
          borrower_name: borrower,
          counterparty_contact: contact,
          grams_out: grams,
          note: note.trim() || null,
          expected_return_at: expectedReturn.value,
        },
        { clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration },
      );
    } catch (loanError) {
      console.error(loanError);
      if (!mountedRef.current) return;
      retryRoleOnClose.current = clientReadOnly;
      setError(
        toErrorMessage(
          loanError,
          t("inventory.error.loanOut", "Failed to loan out roll."),
          t,
        ),
      );
      submittingRef.current = false;
      setBusy(false);
      return;
    }
    if (!mountedRef.current) return;
    // The write succeeded. Close before refreshing the page so a refresh
    // failure cannot offer a second submission of an already-created loan.
    onClose();
    try {
      await onLoanCreated?.({
        spoolId: selectedSpool.id,
        borrowerName: borrower,
        counterpartyContact: contact,
        gramsOut: grams,
        expectedReturnAt: expectedReturn.value,
      });
    } catch (refreshError) {
      console.error(refreshError);
    }
  }

  if (!open) {
    return null;
  }

  return (
    <AppModal
      closeOnBackdrop
      onBackdropClose={busy ? undefined : closeUnlessSubmitting}
      overlayClassName={inventoryModalOverlayClassName}
      panelClassName={inventoryWideModalPanelClassName}
      zIndex={70}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <ModalHeader
          eyebrow={t("inventory.loanTracking", "Loan tracking")}
          title={t("inventory.loanOutRoll", "Loan out roll")}
          onClose={closeUnlessSubmitting}
          closeLabel={t("common.close", "Close")}
          disabled={busy}
          className="px-6 py-4"
        />

        <ModalBody scroll={false} className="flex flex-col px-6 py-6">
          <div className="flex min-h-0 flex-1 flex-col space-y-4">
            {error ? <ModalNotice tone="danger" role="alert">{error}</ModalNotice> : null}

            {loadFailed ? (
              <ModalActionButton onClick={() => void read(spoolSearchQuery, selectedSpool, null, !selectedSpool)} disabled={loading}>
                {t("common.refresh", "Refresh")}
              </ModalActionButton>
            ) : null}

            {loading && !page ? (
              <ContentState kind="loading">{t("inventory.loading", "Loading...")}</ContentState>
            ) : loadFailed ? null : (page?.total ?? spools.length) === 0 ? (
              <ModalNotice className="border-dashed">
                {t(
                  "inventory.noLoanableRolls",
                  "No rolls are currently available to loan out.",
                )}
              </ModalNotice>
            ) : (
              <div className={`${inventoryTwoColumnModalGridClassName} min-h-0 flex-1`}>
                <LoanOutCandidateList
                  disabled={!tauri || busy}
                  searchQuery={spoolSearchQuery}
                  selectedSpoolId={selectedSpool?.id ?? null}
                  page={page}
                  pagePending={loading}
                  onShowMore={() => { if (page && candidatesReadyRef.current) void read(spoolSearchQuery, selectedSpool, page, false); }}
                  spools={spools}
                  onSearchQueryChange={searchSpools}
                  renderVendorBadge={(vendor) => <VendorBadge vendor={vendor} compact />}
                  onSelectSpool={(spool) => { if (candidatesReadyRef.current) selectSpool(spool); }}
                />

                <div className={`${panelCardClassName} flex min-h-0 flex-col overflow-hidden`}>
                  {selectedSpool ? (
                    <div
                      className="min-h-0 overflow-y-auto rounded-[1.4rem] border px-4 py-4 shadow-sm shadow-slate-200/15 dark:shadow-none"
                      style={inventorySwatchPanelStyle(selectedSpool.hexColor, resolvedTheme)}
                    >
                      <SwatchSelectionPreviewHeader
                        eyebrow={t("inventory.selectionPreview", "Selection preview")}
                        size="large"
                        swatchColor={selectedSpool.hexColor}
                      >
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <div className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                            {formatFilamentDisplayTitle(
                              selectedSpool.material,
                              selectedSpool.filamentName,
                              selectedSpool.colorName,
                            )}
                          </div>
                          <VendorBadge vendor={selectedSpool.vendor} compact />
                        </div>
                      </SwatchSelectionPreviewHeader>

                      <ModalDetailGrid className="mt-3 sm:grid-cols-[minmax(0,1.25fr)_minmax(132px,0.8fr)]">
                        <ModalDetailItem
                          card
                          label={t("inventory.reference", "Reference")}
                          title={`#${selectedSpool.id}`}
                          valueClassName="font-mono"
                          style={inventorySwatchInsetStyle(selectedSpool.hexColor, resolvedTheme)}
                        >
                          {selectedReferenceLabel}
                        </ModalDetailItem>
                        <ModalDetailItem
                          card
                          label={t("inventory.remaining", "Remaining")}
                          style={inventorySwatchInsetStyle(selectedSpool.hexColor, resolvedTheme)}
                        >
                          {formatLoanOutGrams(selectedSpool.remainingGrams, locale)}
                        </ModalDetailItem>
                        <ModalDetailItem
                          card
                          label={t("inventory.location", "Location")}
                          title={selectedPlacementLabel ?? ""}
                          className="sm:col-span-2"
                          style={inventorySwatchInsetStyle(selectedSpool.hexColor, resolvedTheme)}
                        >
                          {selectedPlacementLabel}
                        </ModalDetailItem>
                      </ModalDetailGrid>

                      <div className="mt-4 border-t border-white/60 pt-4 dark:border-white/10">
                        <div className={panelTitleClassName}>
                          {t("inventory.loanDetails", "Loan details")}
                        </div>

                        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <ModalFormField label={t("inventory.borrowerName", "Borrower name")}>
                            <input
                              type="text"
                              ref={borrowerRef}
                              aria-label={t("inventory.borrowerName", "Borrower name")}
                              aria-invalid={fieldError?.field === "borrower" || undefined}
                              aria-describedby={fieldError?.field === "borrower" ? "loan-borrower-error" : undefined}
                              value={borrowerName}
                              onChange={(event) => { setBorrowerName(event.target.value); if (fieldError?.field === "borrower") setFieldError(null); }}
                              className={modalFormInputClassName}
                              disabled={!tauri || busy}
                            />
                            {fieldError?.field === "borrower" ? <p id="loan-borrower-error" role="alert" className="text-sm text-red-700 dark:text-red-300">{fieldError.message}</p> : null}
                          </ModalFormField>

                          <ModalFormField
                            label={t(
                              "inventory.borrowerContactOptional",
                              "Contact information (optional)",
                            )}
                          >
                            <input
                              type="text"
                              value={counterpartyContact}
                              onChange={(event) => setCounterpartyContact(event.target.value)}
                              className={modalFormInputClassName}
                              placeholder={t(
                                "inventory.borrowerContactPlaceholder",
                                "Phone, email or handle",
                              )}
                              maxLength={200}
                              disabled={!tauri || busy}
                            />
                          </ModalFormField>

                          <ModalFormField label={t("inventory.measuredTotalWeight", "Measured total weight (g)")}>
                            <input
                              type="number"
                              min={0}
                              step={1}
                              ref={weightRef}
                              aria-label={t("inventory.measuredTotalWeight", "Measured total weight (g)")}
                              aria-invalid={fieldError?.field === "weight" || undefined}
                              value={gramsOut}
                              onChange={(event) => { setGramsOut(event.target.value); if (fieldError?.field === "weight") setFieldError(null); }}
                              className={modalFormInputClassName}
                              aria-describedby={fieldError?.field === "weight" ? "loan-weight-error loan-out-weight-preview" : "loan-out-weight-preview"}
                              disabled={!tauri || busy}
                            />
                            {fieldError?.field === "weight" ? <p id="loan-weight-error" role="alert" className="text-sm text-red-700 dark:text-red-300">{fieldError.message}</p> : null}
                          </ModalFormField>

                          <ModalFormField
                            label={t(
                              "inventory.expectedReturnDateOptional",
                              "Expected return date (optional)",
                            )}
                          >
                            <input
                              type="date"
                              min={today}
                              ref={dateRef}
                              aria-label={t("inventory.expectedReturnDateOptional", "Expected return date (optional)")}
                              aria-invalid={fieldError?.field === "date" || undefined}
                              aria-describedby={fieldError?.field === "date" ? "loan-date-error" : undefined}
                              value={expectedReturnAt}
                              onChange={(event) => { setExpectedReturnAt(event.target.value); if (fieldError?.field === "date") setFieldError(null); }}
                              className={modalFormInputClassName}
                              disabled={!tauri || busy}
                            />
                            {fieldError?.field === "date" ? <p id="loan-date-error" role="alert" className="text-sm text-red-700 dark:text-red-300">{fieldError.message}</p> : null}
                          </ModalFormField>

                          <div id="loan-out-weight-preview" role="status" aria-live="polite" aria-atomic="true" className={`${panelSubtitleClassName} flex flex-wrap items-baseline gap-x-1 sm:col-span-2`}>
                            <span>{t("loans.loanedGrams", "Loaned")}:</span>
                            {previewTotalGrams === null ? "—" : <>
                              <span className="whitespace-nowrap">{formatLoanOutGrams(previewTotalGrams, locale)}</span>{" − "}
                              <span className="whitespace-nowrap">{formatLoanOutGrams(resolveLoanableSpoolTareWeight(selectedSpool), locale)}</span>{" = "}
                              <span className="whitespace-nowrap font-semibold">{formatLoanOutGrams(toLoanedFilamentWeight(selectedSpool, previewTotalGrams), locale)}</span>
                            </>}
                          </div>
                          <div className="empty:hidden sm:col-span-2">
                            <MissingTareNotice tareWeightGrams={selectedSpool.spoolTareWeightGrams} vendor={selectedSpool.vendor} />
                          </div>
                        </div>

                        <div className="mt-3">
                          <ModalFormField
                            label={t("inventory.loanNoteOptional", "Loan note (optional)")}
                          >
                            <textarea
                              value={note}
                              onChange={(event) => setNote(event.target.value)}
                              className={`${modalFormInputClassName} min-h-[88px] resize-y`}
                              disabled={!tauri || busy}
                            />
                          </ModalFormField>
                        </div>

                        <ModalActionButton
                          onClick={() => void handleSubmit()}
                          disabled={!tauri || busy || loading}
                          className="mt-4"
                          fullWidth
                          resolvedTheme={resolvedTheme}
                          size="roomy"
                          swatchColor={selectedSpool.hexColor}
                          variant="solid"
                        >
                          {t("inventory.loanOutRoll", "Loan out roll")}
                        </ModalActionButton>
                      </div>
                    </div>
                  ) : (
                    <ModalNotice className="border-dashed">
                      {t("inventory.chooseRollToLoan", "Choose a roll to loan out.")}
                      {clientReadOnly ? (
                        <div className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">
                          {clientHostWritePaired
                            ? t(
                                "inventory.clientLoanOutPairedHint",
                                "Available rolls are loaded from the host and the loan is created there.",
                              )
                            : t(
                                "inventory.clientLoanOutUnpairedHint",
                                "Pair this desktop client with the host before creating a loan from this device.",
                              )}
                        </div>
                      ) : null}
                    </ModalNotice>
                  )}
                </div>
              </div>
            )}
          </div>
        </ModalBody>
      </div>
    </AppModal>
  );
}
