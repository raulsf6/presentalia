import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { BackLink } from "@/components/BackLink";
import { I18nProvider } from "@/components/I18nProvider";
import { PageSkeleton } from "@/components/PageSkeleton";
import { PollForm } from "@/components/PollForm";
import { getSessionUser } from "@/lib/auth/auth";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";

export default function NewInventoryPollPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NewInventoryPollContent />
    </Suspense>
  );
}

async function NewInventoryPollContent() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }
  if (user.role === "attendee") {
    notFound();
  }

  const locale = await getLocale();
  const t = createTranslator(locale);

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-lg px-6 py-12">
        <div className="mb-8 flex items-center justify-between gap-4">
          <h1 className="font-display text-ink text-2xl">
            {t("activities.newPoll")}
          </h1>
          <BackLink href="/activities/new" label={t("activities.back")} />
        </div>
        <div className="card p-6">
          <PollForm />
        </div>
      </main>
    </I18nProvider>
  );
}
