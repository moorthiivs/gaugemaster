import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { LayoutDashboard, Sliders, ShieldCheck, Loader2 } from "lucide-react";
import { useAuth } from "@/lib/auth";
import httpClient from "@/lib/httpClient";

interface DashboardConfigState {
  warningDays: number;
  widgets: Record<string, boolean>;
}

const DEFAULT_DASHBOARD_CONFIG: DashboardConfigState = {
  warningDays: 7,
  widgets: {
    overallProgress: true,
    overdue: true,
    dueToday: true,
    periodProgress: true,
    dueSoon: true,
    compliance: true,
    totalMaster: true,
  },
};

const DASHBOARD_KPI_ITEMS = [
  {
    key: "overallProgress",
    title: "Calibration Overall Progress KPI",
    desc: "Displays total completion ratio (e.g. 200 / 3,500 - 5.71%) with progress bar",
  },
  {
    key: "overdue",
    title: "Overdue Instruments KPI",
    desc: "Displays count of overdue instruments with red alert status",
  },
  {
    key: "dueToday",
    title: "Due Today KPI",
    desc: "Displays count of instruments scheduled for calibration today",
  },
  {
    key: "periodProgress",
    title: "Period Progress KPI",
    desc: "Displays calibration completion ratio for the selected date range",
  },
  {
    key: "dueSoon",
    title: "Due Soon (30 Days) KPI",
    desc: "Displays instruments due for calibration within 30 days",
  },
  {
    key: "compliance",
    title: "Calibration Compliance % KPI",
    desc: "Displays percentage of compliant (non-overdue) instruments",
  },
  {
    key: "totalMaster",
    title: "Total Master Inventory KPI",
    desc: "Displays total instruments count breakdown",
  },
] as const;

export default function DashboardDisplayConfig() {
  const { user, setUser } = useAuth();
  const queryClient = useQueryClient();
  const [dashboardConfig, setDashboardConfig] = useState<DashboardConfigState>(DEFAULT_DASHBOARD_CONFIG);
  const [savedConfig, setSavedConfig] = useState<DashboardConfigState>(DEFAULT_DASHBOARD_CONFIG);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!user?.id) return;
    let active = true;

    const loadConfig = async () => {
      try {
        setLoading(true);
        const response = await httpClient.get("/settings/fetchmailconfig", {
          params: { userId: user.id, companyId: user.companyId },
        });
        if (!active) return;

        if (response.status === 200 && response.data?.dashboardConfig) {
          const loaded: DashboardConfigState = {
            warningDays: response.data.dashboardConfig.warningDays ?? 7,
            widgets: {
              ...DEFAULT_DASHBOARD_CONFIG.widgets,
              ...(response.data.dashboardConfig.widgets || {}),
            },
          };
          setDashboardConfig(loaded);
          setSavedConfig(loaded);
        }
      } catch (error) {
        console.error("Failed to fetch dashboard display configuration", error);
      } finally {
        if (active) setLoading(false);
      }
    };

    loadConfig();
    return () => {
      active = false;
    };
  }, [user?.id, user?.companyId]);

  const handleSave = async () => {
    if (!user?.id || isSaving) return;
    try {
      setIsSaving(true);
      const response = await httpClient.post("/settings/mailconfig", {
        dashboardConfig,
        userId: user.id,
        companyId: user.companyId,
      });
      if (response.status === 201 || response.status === 200) {
        const { id } = response.data || {};
        if (id && user.settingsid !== id) {
          setUser({ ...user, settingsid: id });
        }
      }
      setSavedConfig(dashboardConfig);
      queryClient.invalidateQueries({ queryKey: ["dashboardConfig"] });
      toast({
        title: "Configuration saved",
        description: "Dashboard & inventory display settings saved successfully.",
      });
    } catch (error: any) {
      const rawMsg = error?.response?.data?.message;
      const errMsg = Array.isArray(rawMsg)
        ? rawMsg.join(", ")
        : rawMsg || error?.message || "Failed to save configuration";
      toast({
        title: "Save failed",
        description: errMsg,
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <Card className="bg-card/50 border-border/50">
          <CardHeader>
            <Skeleton className="h-5 w-64 mb-2" />
            <Skeleton className="h-3 w-80" />
          </CardHeader>
          <CardContent className="space-y-4">
            <Skeleton className="h-28 max-w-md rounded-xl" />
            <div className="grid gap-3 grid-cols-1 md:grid-cols-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-16 rounded-xl" />
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <LayoutDashboard className="w-5 h-5 text-primary" />
            <CardTitle>Dashboard & Inventory Display Configuration</CardTitle>
          </div>
          <CardDescription>
            Configure inventory row color warning period and dashboard KPI card visibility preferences
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Warning Period Days */}
          <div className="space-y-2 max-w-md p-4 rounded-xl border bg-card/60 backdrop-blur-sm">
            <Label className="text-sm font-semibold flex items-center gap-2">
              <Sliders className="w-4 h-4 text-amber-500" />
              Due Date Warning Period (Days)
            </Label>
            <p className="text-xs text-muted-foreground">
              Instruments approaching their due date within this number of days will be highlighted in{" "}
              <span className="text-amber-600 dark:text-amber-400 font-bold">Yellow</span> in the Inventory List.
            </p>
            <div className="flex items-center gap-3 pt-1">
              <Input
                type="number"
                min={1}
                max={90}
                value={dashboardConfig.warningDays}
                onChange={(e) =>
                  setDashboardConfig((prev) => ({
                    ...prev,
                    warningDays: Math.min(90, Math.max(1, parseInt(e.target.value) || 7)),
                  }))
                }
                className="w-28 font-bold text-center h-10"
              />
              <span className="text-sm font-medium text-muted-foreground">Days before due date</span>
            </div>
          </div>

          {/* KPI Widget Visibility Switches */}
          <div className="space-y-3">
            <Label className="text-sm font-semibold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-primary" />
              Dashboard KPI & Widget Visibility Configuration
            </Label>
            <p className="text-xs text-muted-foreground">
              Enable or disable individual KPI cards and widgets rendered on the Analytics Dashboard.
            </p>

            <div className="grid gap-3 grid-cols-1 md:grid-cols-2 pt-2">
              {DASHBOARD_KPI_ITEMS.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between p-3.5 rounded-xl border bg-muted/20 hover:bg-muted/40 transition-colors"
                >
                  <div className="space-y-0.5 pr-3">
                    <p className="text-xs font-bold text-foreground">{item.title}</p>
                    <p className="text-[11px] text-muted-foreground leading-tight">{item.desc}</p>
                  </div>
                  <Switch
                    checked={dashboardConfig.widgets[item.key] !== false}
                    onCheckedChange={(checked) =>
                      setDashboardConfig((prev) => ({
                        ...prev,
                        widgets: {
                          ...prev.widgets,
                          [item.key]: checked,
                        },
                      }))
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-3 pt-4">
        <Button variant="outline" onClick={() => setDashboardConfig(savedConfig)} disabled={isSaving}>
          Reset
        </Button>
        <Button onClick={handleSave} disabled={isSaving}>
          {isSaving ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Saving...
            </>
          ) : (
            "Save Configuration"
          )}
        </Button>
      </div>
    </div>
  );
}
