"use client";

import Link from "next/link";
import { useMemo, useRef, useState, useTransition } from "react";

import { removeTalkGuestAction } from "@/actions/anonymous-access";
import { removeRosterEntryAction } from "@/actions/roster";
import { AddPeopleForm } from "@/components/AddPeopleForm";
import { CopyLinkButton } from "@/components/CopyLinkButton";
import { useI18n } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { Popup } from "@/components/Popup";
import { PrivacySettings } from "@/components/PrivacySettings";
import { LockIcon, QrIcon, UserPlusIcon } from "@/components/icons";
import { useLiveResults } from "@/components/useLiveResults";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";
import { formatDate } from "@/lib/i18n/translate";

export type RosterPerson = {
  userId: string;
  email: string | null;
  addedAt: string;
  emailVerifiedAt: string | null;
};

export type GuestListEntry = {
  id: string;
  username: string;
  joinedAt: string;
};

type GuestPayload = { guests: GuestListEntry[] };

type Filter = "all" | "attendee" | "guest";

const FILTERS: ReadonlyArray<{ value: Filter; label: MessageKey }> = [
  { value: "all", label: "roster.filter.all" },
  { value: "attendee", label: "roster.filter.attendee" },
  { value: "guest", label: "roster.filter.guest" },
];

/**
 * One roster for everyone in the talk: invited attendees and the anonymous
 * guests who joined through the link. Filters and search narrow the same list,
 * while clear labeled buttons open the invite form, access settings, and QR.
 */
export function RosterScreen({
  talkId,
  talkName,
  roster,
  initialGuests,
  isPublic,
  joinOpen,
  joinUrl,
}: {
  talkId: string;
  talkName: string;
  roster: RosterPerson[];
  initialGuests: GuestListEntry[];
  isPublic: boolean;
  joinOpen: boolean;
  joinUrl: string;
}) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [removedGuestIds, setRemovedGuestIds] = useState<string[]>([]);
  const [confirmingGuestId, setConfirmingGuestId] = useState<string | null>(
    null,
  );
  const [pendingGuestId, setPendingGuestId] = useState<string | null>(null);
  const [pendingAttendeeId, setPendingAttendeeId] = useState<string | null>(
    null,
  );
  const [guestError, setGuestError] = useState<ErrorState | null>(null);
  const [attendeeError, setAttendeeError] = useState<ErrorState | null>(null);
  const [, startRemoveTransition] = useTransition();
  const addDialog = useRef<HTMLDialogElement>(null);
  const privacyDialog = useRef<HTMLDialogElement>(null);

  const { payload, accessRevoked } = useLiveResults<GuestPayload>({
    initial: { guests: initialGuests },
    url: `/api/talks/${talkId}/guests`,
    isActive: () => true,
    intervalMs: 2_000,
  });

  const guests = (payload?.guests ?? initialGuests).filter(
    (guest) => !removedGuestIds.includes(guest.id),
  );
  const total = roster.length + guests.length;

  const counts = useMemo(
    () => ({
      all: total,
      attendee: roster.length,
      guest: guests.length,
    }),
    [total, roster.length, guests.length],
  );

  const query = search.trim().toLowerCase();
  const filteredRoster = useMemo(
    () =>
      filter === "guest"
        ? []
        : query
          ? roster.filter((entry) =>
              (entry.email ?? "").toLowerCase().includes(query),
            )
          : roster,
    [filter, query, roster],
  );
  const filteredGuests = useMemo(
    () =>
      filter === "attendee"
        ? []
        : query
          ? guests.filter((guest) =>
              guest.username.toLowerCase().includes(query),
            )
          : guests,
    [filter, query, guests],
  );
  const visibleCount = filteredRoster.length + filteredGuests.length;

  function removeAttendee(userId: string) {
    setAttendeeError(null);
    setPendingAttendeeId(userId);
    startRemoveTransition(async () => {
      try {
        const result = await removeRosterEntryAction(talkId, userId);
        if (!result.ok) {
          setAttendeeError(toErrorState(result, "errors.roster.removeFailed"));
        }
      } finally {
        setPendingAttendeeId(null);
      }
    });
  }

  async function removeGuest(guestId: string) {
    setGuestError(null);
    setPendingGuestId(guestId);
    try {
      const result = await removeTalkGuestAction(talkId, guestId);
      if (!result.ok) {
        setGuestError(toErrorState(result, "errors.roster.removeGuestFailed"));
      } else {
        setRemovedGuestIds((ids) => [...ids, guestId]);
        setConfirmingGuestId(null);
      }
    } finally {
      setPendingGuestId(null);
    }
  }

  return (
    <>
      <div className="mb-8 flex flex-col gap-4">
        <div>
          <h1 className="font-display text-ink text-2xl">
            {t("roster.title")}
          </h1>
          <p className="text-muted mt-1 text-sm font-semibold">
            {t("roster.subtitle", { name: talkName })}
          </p>
          <p className="text-muted mt-2 text-xs font-semibold">
            {isPublic
              ? joinOpen
                ? t("roster.publicOpen")
                : t("roster.publicClosed")
              : t("roster.private")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => addDialog.current?.showModal()}
            className="btn btn-small"
          >
            <UserPlusIcon className="size-4 shrink-0" />
            {t("roster.addAttendees")}
          </button>
          <button
            type="button"
            onClick={() => privacyDialog.current?.showModal()}
            className="btn btn-ghost btn-small"
          >
            <LockIcon className="size-4 shrink-0" />
            {t("roster.privacySettings")}
          </button>
          {isPublic ? (
            <>
              <Link
                href={`/talks/${talkId}/join-qr`}
                className="btn btn-ghost btn-small"
              >
                <QrIcon className="size-4 shrink-0" />
                {t("talk.joinQr")}
              </Link>
              <CopyLinkButton value={joinUrl} />
            </>
          ) : null}
        </div>
      </div>

      {accessRevoked ? (
        <p role="alert" className="alert alert-err mb-4">
          {t("roster.noAccess")}
        </p>
      ) : null}

      {total >= 5 ? (
        <div className="relative mb-3">
          <input
            type="text"
            inputMode="search"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("roster.searchPlaceholder")}
            aria-label={t("roster.searchPlaceholder")}
            className="input pr-10"
          />
          {search ? (
            <button
              type="button"
              aria-label={t("roster.clearSearch")}
              onClick={() => setSearch("")}
              className="text-muted hover:text-ink focus-visible:outline-ink absolute top-1/2 right-2 -translate-y-1/2 rounded px-1.5 text-lg leading-none font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={t("roster.filter")}
          className="flex flex-wrap gap-1.5"
        >
          {FILTERS.map((option) => {
            const selected = filter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                onClick={() => setFilter(option.value)}
                className={`chip focus-visible:outline-ink cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
                  selected
                    ? "bg-ink text-cream"
                    : "text-muted hover:bg-cream2 hover:text-ink bg-white"
                }`}
              >
                {t(option.label)}
                <span className={selected ? "text-cream/70" : "text-inkfaint"}>
                  {counts[option.value]}
                </span>
              </button>
            );
          })}
        </div>
        <p aria-live="polite" className="text-muted text-xs font-semibold">
          {t(total === 1 ? "roster.showing.one" : "roster.showing.other", {
            visible: visibleCount,
            total,
          })}
        </p>
      </div>

      {total === 0 ? (
        <div className="empty flex flex-col items-center gap-4">
          <p>{t("roster.empty.all")}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => addDialog.current?.showModal()}
              className="btn btn-small"
            >
              {t("roster.addAttendees")}
            </button>
            <button
              type="button"
              onClick={() => privacyDialog.current?.showModal()}
              className="btn btn-ghost btn-small"
            >
              {t("roster.privacySettings")}
            </button>
          </div>
        </div>
      ) : filter === "attendee" && roster.length === 0 ? (
        <div className="empty flex flex-col items-center gap-3">
          <p>{t("roster.empty.attendee")}</p>
          <button
            type="button"
            onClick={() => addDialog.current?.showModal()}
            className="btn btn-small"
          >
            {t("roster.addAttendees")}
          </button>
        </div>
      ) : filter === "guest" && guests.length === 0 ? (
        <p className="empty">{t("roster.empty.guest")}</p>
      ) : visibleCount === 0 ? (
        <div className="empty flex flex-col items-center gap-3">
          <p>{t("roster.noneMatch")}</p>
          <button
            type="button"
            onClick={() => setSearch("")}
            className="btn btn-ghost btn-small"
          >
            {t("roster.clearSearch")}
          </button>
        </div>
      ) : (
        <ul className="card divide-ink/10 divide-y-2 divide-dashed overflow-hidden">
          {filteredRoster.map((entry) => (
            <li
              key={entry.userId}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="chip bg-coral text-ink">
                    {t("roster.chip.attendee")}
                  </span>
                  <span className="text-ink truncate font-mono text-sm font-bold">
                    {entry.email ?? t("common.noEmail")}
                  </span>
                </div>
                <span className="text-muted text-xs font-semibold">
                  {t("roster.added", {
                    date: formatDate(locale, new Date(entry.addedAt), {
                      month: "short",
                      day: "numeric",
                      timeZone: "UTC",
                    }),
                  })}
                  {entry.emailVerifiedAt
                    ? t("roster.emailVerified")
                    : t("roster.emailNotVerified")}
                </span>
              </div>
              <button
                type="button"
                disabled={pendingAttendeeId === entry.userId}
                onClick={() => removeAttendee(entry.userId)}
                className="btn btn-ghost btn-small shrink-0"
              >
                {pendingAttendeeId === entry.userId ? (
                  <>
                    {t("roster.removing")} <LoadingDots />
                  </>
                ) : (
                  t("common.remove")
                )}
              </button>
            </li>
          ))}

          {filteredGuests.map((guest) => (
            <li key={guest.id} className="flex flex-col gap-3 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="chip bg-cream2 text-ink">
                      {t("roster.chip.guest")}
                    </span>
                    <span className="text-ink truncate text-sm font-bold">
                      {guest.username}
                    </span>
                  </div>
                  <span className="text-muted text-xs font-semibold">
                    {t("roster.joined", {
                      date: formatDate(locale, new Date(guest.joinedAt), {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                        timeZone: "UTC",
                      }),
                    })}
                  </span>
                </div>
                {confirmingGuestId === guest.id ? null : (
                  <button
                    type="button"
                    aria-label={t("roster.removeGuestAria", {
                      name: guest.username,
                    })}
                    onClick={() => {
                      setGuestError(null);
                      setConfirmingGuestId(guest.id);
                    }}
                    className="btn btn-danger btn-small shrink-0"
                  >
                    {t("common.remove")}
                  </button>
                )}
              </div>

              {confirmingGuestId === guest.id ? (
                <div
                  role="alertdialog"
                  aria-label={t("roster.removeGuestAria", {
                    name: guest.username,
                  })}
                  className="border-red bg-redsoft flex flex-col gap-3 rounded-lg border-[2.5px] p-3"
                >
                  <p className="text-reddeep text-sm font-bold">
                    {t("roster.removeGuestConfirm", {
                      name: guest.username,
                    })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={pendingGuestId === guest.id}
                      onClick={() => removeGuest(guest.id)}
                      className="btn btn-red btn-small"
                    >
                      {pendingGuestId === guest.id ? (
                        <>
                          {t("roster.removing")} <LoadingDots />
                        </>
                      ) : (
                        t("roster.yesRemoveGuest")
                      )}
                    </button>
                    <button
                      type="button"
                      autoFocus
                      disabled={pendingGuestId === guest.id}
                      onClick={() => {
                        setConfirmingGuestId(null);
                        setGuestError(null);
                      }}
                      className="btn btn-ghost btn-small"
                    >
                      {t("common.cancel")}
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {attendeeError ? (
        <p role="alert" className="text-red mt-3 text-sm font-bold">
          {t(attendeeError.key, attendeeError.params)}
        </p>
      ) : null}
      {guestError ? (
        <p role="alert" className="text-red mt-3 text-sm font-bold">
          {t(guestError.key, guestError.params)}
        </p>
      ) : null}

      <Popup ref={addDialog} title={t("roster.addDialog")}>
        <AddPeopleForm talkId={talkId} />
      </Popup>
      <Popup ref={privacyDialog} title={t("roster.privacyDialog")}>
        <PrivacySettings
          talkId={talkId}
          isPublic={isPublic}
          joinOpen={joinOpen}
          joinUrl={joinUrl}
        />
      </Popup>
    </>
  );
}
