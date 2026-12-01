import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { I18nProvider } from "@/components/I18nProvider";
import { PageSkeleton } from "@/components/PageSkeleton";
import { TalksList } from "@/components/TalksList";
import { getSessionUser } from "@/lib/auth/auth";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";
import { loadTalkList } from "@/lib/talks/membership";

export default function TalksPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TalksContent />
    </Suspense>
  );
}

async function TalksContent() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }

  const rows = await loadTalkList(user.id, user.role);
  const locale = await getLocale();
  const t = createTranslator(locale);

  const talkCards = rows.map((talk) => ({
    id: talk.id,
    name: talk.name,
    description: talk.description,
    heldAt: talk.heldAt ? talk.heldAt.toISOString() : null,
    isPublic: talk.isPublic,
    slidesUpdatedAt: talk.slidesUpdatedAt
      ? talk.slidesUpdatedAt.toISOString()
      : null,
    ownerEmail: talk.ownerEmail,
    showOwner: user.role === "admin" && Boolean(talk.createdBy),
  }));

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-2xl px-6 py-12">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-ink text-2xl">
              {user.role === "admin"
                ? t("talks.title.all")
                : t("talks.title.yours")}
            </h1>
            <p className="text-muted mt-1 text-sm font-semibold">
              {user.role === "admin"
                ? t("talks.subtitle.admin")
                : user.role === "presenter"
                  ? t("talks.subtitle.presenter")
                  : t("talks.subtitle.attendee")}
            </p>
          </div>
          {user.role !== "attendee" ? (
            <Link href="/talks/new" className="btn btn-small w-fit shrink-0">
              {t("talks.new")}
            </Link>
          ) : null}
        </div>

        {talkCards.length === 0 ? (
          <div className="empty flex flex-col items-center gap-4">
            <p>
              {user.role === "admin"
                ? t("talks.empty.admin")
                : user.role === "presenter"
                  ? t("talks.empty.presenter")
                  : t("talks.empty.attendee")}
            </p>
            {user.role !== "attendee" ? (
              <Link href="/talks/new" className="btn btn-small">
                {t("talks.new")}
              </Link>
            ) : null}
          </div>
        ) : (
          <TalksList talks={talkCards} />
        )}
      </main>
    </I18nProvider>
  );
}
