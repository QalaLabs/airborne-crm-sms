"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Mail, MessageCircle, Workflow } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api";
import { toast } from "@/components/ui/use-toast";

interface ControlView {
  key: string;
  channel: "EMAIL" | "WHATSAPP";
  label: string;
  description: string;
  audience: "candidate" | "staff";
  enabled: boolean;
}

interface ControlsResponse {
  controls: ControlView[];
  whatsappNotifications: boolean;
}

interface InteraktAutomationRow {
  id: string;
  name: string;
  courseKey: string | null;
  workflowRef: string | null;
  isActive: boolean;
  leadsProcessed: number;
  leadsFailed: number;
  lastStatus: string | null;
}

function Row({
  title,
  desc,
  badge,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  desc: string;
  badge?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 p-4 rounded-xl bg-secondary/30 border border-white/5">
      <div className="min-w-0">
        <p className="text-xs font-bold text-white flex items-center gap-2">
          {title}
          {badge && (
            <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded-full border border-white/10 text-muted-foreground">
              {badge}
            </span>
          )}
        </p>
        <p className="text-[11px] text-muted-foreground mt-0.5">{desc}</p>
      </div>
      <Switch aria-label={title} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/**
 * One place to switch every automated email / WhatsApp send on or off.
 * Interakt-side workflow steps run inside Interakt and cannot be paused from
 * here; the per-course toggles stop Airborne sending the lead_created trigger.
 */
export function AutomationControlsCard() {
  const queryClient = useQueryClient();

  const controls = useQuery({
    queryKey: ["automations", "controls"],
    queryFn: () => apiFetch<ControlsResponse>("/automations/controls"),
  });
  const interakt = useQuery({
    queryKey: ["whatsapp", "automations"],
    queryFn: () => apiFetch<InteraktAutomationRow[]>("/whatsapp/automations"),
  });

  const controlMutation = useMutation({
    mutationFn: (v: { key: string; enabled: boolean }) =>
      apiFetch<ControlsResponse>("/automations/controls", { method: "PATCH", body: JSON.stringify(v) }),
    onSuccess: (data) => {
      queryClient.setQueryData(["automations", "controls"], data);
      toast({ title: "Automation updated" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const masterMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      apiFetch("/whatsapp/settings", { method: "PATCH", body: JSON.stringify({ whatsappNotifications: enabled }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["automations", "controls"] });
      queryClient.invalidateQueries({ queryKey: ["whatsapp", "settings"] });
      toast({ title: "Automation updated" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const courseMutation = useMutation({
    mutationFn: (v: { id: string; isActive: boolean }) =>
      apiFetch<InteraktAutomationRow[]>("/whatsapp/automations", { method: "PATCH", body: JSON.stringify(v) }),
    onSuccess: (data) => {
      queryClient.setQueryData(["whatsapp", "automations"], data);
      toast({ title: "Automation updated" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (controls.isLoading || !controls.data) return <Skeleton className="h-64 w-full max-w-3xl" />;

  const email = controls.data.controls.filter((c) => c.channel === "EMAIL");
  const whatsapp = controls.data.controls.filter((c) => c.channel === "WHATSAPP");

  return (
    <div className="space-y-6 max-w-3xl" data-testid="automation-controls-card">
      <section className="glass-card rounded-2xl p-6 border border-white/10 space-y-4">
        <div className="border-b border-white/10 pb-4">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Mail className="h-5 w-5 text-primary" /> Email automations
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Automatic emails the CRM sends on its own. Everything is on by default; switch off what you don&apos;t want.
            Manual sends and team invites are not affected.
          </p>
        </div>
        {email.map((c) => (
          <Row
            key={c.key}
            title={c.label}
            desc={c.description}
            badge={c.audience === "staff" ? "to staff" : undefined}
            checked={c.enabled}
            disabled={controlMutation.isPending}
            onChange={(enabled) => controlMutation.mutate({ key: c.key, enabled })}
          />
        ))}
      </section>

      <section className="glass-card rounded-2xl p-6 border border-white/10 space-y-4">
        <div className="border-b border-white/10 pb-4">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-primary" /> WhatsApp automations
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Template sends the CRM triggers itself. Conversations, campaigns and the steps inside Interakt workflows
            run in Interakt and can&apos;t be paused from here.
          </p>
        </div>
        <Row
          title="All automated WhatsApp templates (master switch)"
          desc="Turns off every templated WhatsApp send from workflows and notifications. Off by default until enabled."
          checked={controls.data.whatsappNotifications}
          disabled={masterMutation.isPending}
          onChange={(enabled) => masterMutation.mutate(enabled)}
        />
        {whatsapp.map((c) => (
          <Row
            key={c.key}
            title={c.label}
            desc={c.description}
            checked={c.enabled}
            disabled={controlMutation.isPending}
            onChange={(enabled) => controlMutation.mutate({ key: c.key, enabled })}
          />
        ))}
      </section>

      <section className="glass-card rounded-2xl p-6 border border-white/10 space-y-4">
        <div className="border-b border-white/10 pb-4">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Workflow className="h-5 w-5 text-primary" /> Interakt new-lead nurture (per course)
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Switching a course off stops the CRM sending the <span className="font-mono">lead_created</span> trigger
            to Interakt, so its nurture sequence never starts for new leads. A sequence already running in Interakt
            for an existing lead can only be stopped inside Interakt.
          </p>
        </div>
        {interakt.isLoading && <Skeleton className="h-16 w-full" />}
        {interakt.data?.map((a) => (
          <Row
            key={a.id}
            title={a.name}
            desc={`${a.leadsProcessed} sent · ${a.leadsFailed} failed${a.workflowRef ? ` · workflow ${a.workflowRef}` : ""}`}
            checked={a.isActive}
            disabled={courseMutation.isPending}
            onChange={(isActive) => courseMutation.mutate({ id: a.id, isActive })}
          />
        ))}
      </section>
    </div>
  );
}
