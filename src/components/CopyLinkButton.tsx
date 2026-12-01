"use client";

import { useEffect, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { CheckIcon, CopyIcon } from "@/components/icons";

/**
 * One-click copy button for join links, using the app's ghost button style.
 * Shows an immediate confirmation state for 2 seconds after copying.
 */
export function CopyLinkButton({
  value,
  className,
}: {
  value: string;
  className?: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Clipboard API may be unavailable on non-secure origins; ignore quietly.
    }
  }

  return (
    <button
      type="button"
      onClick={onCopy}
      className={`btn btn-ghost btn-small ${className ?? ""}`}
    >
      {copied ? (
        <>
          <CheckIcon className="text-green size-4 shrink-0" />
          <span className="text-green">{t("common.copied")}</span>
        </>
      ) : (
        <>
          <CopyIcon className="size-4 shrink-0" />
          <span>{t("common.copyLink")}</span>
        </>
      )}
    </button>
  );
}
