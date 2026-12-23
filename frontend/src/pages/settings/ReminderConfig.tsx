import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/hooks/use-toast";
import { X, Plus, Mail, Clock, AlertCircle, Loader2, LayoutDashboard, Sliders, ShieldCheck, MapPin, Globe } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";
import httpClient from "@/lib/httpClient";
import { Skeleton } from "@/components/ui/skeleton";
import FrequencyDialog from "@/components/FrequencyDialog";

type ReminderRole = "junior" | "senior" | "supervisor";
type ReminderFrequency = "normal" | "important" | "critical";

export interface ReminderRecipientItem {
  email: string;
  location?: string;
}

export const normalizeRecipient = (item: string | ReminderRecipientItem): ReminderRecipientItem => {
  if (typeof item === "string") return { email: item, location: "" };
  return { email: item.email || "", location: item.location || "" };
};

interface ReminderConfig {
  frequency: ReminderFrequency;
  recipients: {
    junior: (string | ReminderRecipientItem)[];
    senior: (string | ReminderRecipientItem)[];
    supervisor: (string | ReminderRecipientItem)[];
  };
}

export default function ReminderConfig() {


  const { user, setUser } = useAuth()
  const [config, setConfig] = useState<ReminderConfig>({
    frequency: "normal",
    recipients: {
      junior: [],
      senior: [],
      supervisor: [],
    },
  });
  const [dashboardConfig, setDashboardConfig] = useState<{
    warningDays: number;
    widgets: Record<string, boolean>;
  }>({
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
  });
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const [isFrequencymodel, setisFrequencymodel] = useState(false);

  const [recipient_role, setrecipient_role] = useState('')

  const [frequencyData, setfrequencyData] = useState([]);

  const [emailInputs, setEmailInputs] = useState({
    junior: "",
    senior: "",
    supervisor: "",
  });

  const [locationInputs, setLocationInputs] = useState<{
    junior: string;
    senior: string;
    supervisor: string;
  }>({
    junior: "ALL",
    senior: "ALL",
    supervisor: "ALL",
  });

  const [availableLocations, setAvailableLocations] = useState<string[]>([]);

  const roleInfo = {
    junior: {
      title: "Calibration Junior/Engineer",
      description: "Receives reminders 2 days before due date",
      icon: "👨‍🔧",
      color: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
    },
    senior: {
      title: "Calibration Senior",
      description: "Receives reminders on the due date",
      icon: "👨‍💼",
      color: "bg-purple-500/10 text-purple-700 dark:text-purple-300",
    },
    supervisor: {
      title: "Supervisor",
      description: "Receives urgent reminders 7 days after due date",
      icon: "👔",
      color: "bg-red-500/10 text-red-700 dark:text-red-300",

    },
  };

  const frequencyOptions = [
    {
      value: "normal",
      label: "Normal",
      description: "Standard reminder frequency",
      color: "bg-green-500",
    },
    {
      value: "important",
      label: "Important",
      description: "Increased reminder frequency",
      color: "bg-orange-500",
    },
    {
      value: "critical",
      label: "Critical",
      description: "Maximum reminder frequency",
      color: "bg-red-500",
    },
  ];

  const validateEmail = (email: string): boolean => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email.trim());
  };

  const fetchAvailableLocations = async () => {
    try {
      const locSet = new Set<string>();
      if (user?.id) {
        const res1 = await httpClient.get(`/instruments/filters/${user.id}`).catch(() => null);
        if (res1?.data?.location && Array.isArray(res1.data.location)) {
          res1.data.location.forEach((l: string) => {
            if (l && l.trim()) locSet.add(l.trim());
          });
        }
      }
      if (user?.companyId) {
        const res2 = await httpClient.get(`/settings/location-emails?companyId=${user.companyId}`).catch(() => null);
        if (Array.isArray(res2?.data)) {
          res2.data.forEach((item: any) => {
            if (item.location && item.location.trim()) locSet.add(item.location.trim());
          });
        }
      }
      setAvailableLocations(Array.from(locSet).sort());
    } catch (err) {
      console.error("Failed to load locations", err);
    }
  };

    const persistSettings = async (
      nextConfig: ReminderConfig,
      nextDashboardConfig = dashboardConfig,
    ) => {
      if (!user?.id) {
        throw new Error("User session not ready");
      }
      const payload = {
        juniorRecipients: nextConfig.recipients.junior,
        seniorRecipients: nextConfig.recipients.senior,
        supervisorRecipients: nextConfig.recipients.supervisor,
        reminderFrequency: nextConfig.frequency,
        dashboardConfig: nextDashboardConfig,
        userId: user.id,
        companyId: user.companyId,
      };
      const response = await httpClient.post('/settings/mailconfig', payload);
      if (response.status === 201 || response.status === 200) {
        const { id } = response.data || {};
        if (id && user.settingsid !== id) {
          setUser({ ...user, settingsid: id });
        }
      }
      return response.data;
    };

    const addEmail = async (role: ReminderRole) => {
      if (isSaving) return;
      const email = emailInputs[role].trim();
      const location = locationInputs[role] === "ALL" ? "" : locationInputs[role].trim();

      if (!email) {
        toast({
          title: "Email required",
          description: "Please enter an email address",
          variant: "destructive",
        });
        return;
      }

      if (!validateEmail(email)) {
        toast({
          title: "Invalid email",
          description: "Please enter a valid email address",
          variant: "destructive",
        });
        return;
      }

      const isDuplicate = config.recipients[role].some((r) => {
        const norm = normalizeRecipient(r);
        return (
          norm.email.toLowerCase() === email.toLowerCase() &&
          norm.location.toLowerCase() === location.toLowerCase()
        );
      });

      if (isDuplicate) {
        toast({
          title: "Duplicate recipient",
          description: location
            ? `${email} is already added for location "${location}"`
            : `${email} is already added as Global recipient`,
          variant: "destructive",
        });
        return;
      }

      const prevConfig = config;
      const newRecipient: ReminderRecipientItem = { email, location };
      const nextConfig: ReminderConfig = {
        ...prevConfig,
        recipients: {
          ...prevConfig.recipients,
          [role]: [...prevConfig.recipients[role], newRecipient],
        },
      };

      setConfig(nextConfig);
      try {
        setIsSaving(true);
        await persistSettings(nextConfig);
        setEmailInputs((prev) => ({ ...prev, [role]: "" }));
        setLocationInputs((prev) => ({ ...prev, [role]: "ALL" }));
        toast({
          title: "Recipient saved",
          description: location
            ? `${email} saved for ${roleInfo[role].title} (${location})`
            : `${email} saved for ${roleInfo[role].title} (Global / All Locations)`,
        });
      } catch (error: any) {
        setConfig(prevConfig);
        const rawMsg = error?.response?.data?.message;
        const errMsg = Array.isArray(rawMsg) ? rawMsg.join(", ") : rawMsg || error?.message || "Failed to save recipient";
        toast({
          title: "Failed to save recipient",
          description: errMsg,
          variant: "destructive",
        });
      } finally {
        setIsSaving(false);
      }
    };

  const removeEmail = async (role: ReminderRole, indexToRemove: number) => {
    if (isSaving) return;
    const prevConfig = config;
    const nextConfig: ReminderConfig = {
      ...prevConfig,
      recipients: {
        ...prevConfig.recipients,
        [role]: prevConfig.recipients[role].filter((_, idx) => idx !== indexToRemove),
      },
    };

    setConfig(nextConfig);
    try {
      setIsSaving(true);
      await persistSettings(nextConfig);
      toast({
        title: "Recipient removed",
        description: `Recipient has been removed from ${roleInfo[role].title}`,
      });
    } catch (error: any) {
      setConfig(prevConfig);
      const rawMsg = error?.response?.data?.message;
      const errMsg = Array.isArray(rawMsg) ? rawMsg.join(", ") : rawMsg || error?.message || "Failed to remove recipient";
      toast({
        title: "Failed to remove recipient",
        description: errMsg,
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSave = async () => {
    try {
      setIsSaving(true);
      await persistSettings(config, dashboardConfig);
      toast({
        title: "Configuration saved",
        description: "System & dashboard display settings saved successfully.",
      });
    } catch (error: any) {
      const rawMsg = error?.response?.data?.message;
      const errMsg = Array.isArray(rawMsg) ? rawMsg.join(", ") : rawMsg || error?.message || "Failed to save configuration";
      toast({
        title: "Save failed",
        description: errMsg,
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const fetchemailConfig = async () => {
    if (!user?.id) return;
    try {
      setLoading(true);
      const params = { userId: user.id, companyId: user.companyId };
      const response = await httpClient.get('/settings/fetchmailconfig', { params })

      if (response.status === 200 && response.data) {
        const data = response.data;
        setConfig({
          frequency: data.reminderFrequency || "normal",
          recipients: {
            junior: data.juniorRecipients || [],
            senior: data.seniorRecipients || [],
            supervisor: data.supervisorRecipients || [],
          },
        });

        if (data.dashboardConfig) {
          setDashboardConfig({
            warningDays: data.dashboardConfig.warningDays ?? 7,
            widgets: {
              overallProgress: true,
              overdue: true,
              dueToday: true,
              periodProgress: true,
              dueSoon: true,
              compliance: true,
              totalMaster: true,
              ...(data.dashboardConfig.widgets || {}),
            },
          });
        }
      }
    } catch (error) {
      console.log(error);
    } finally {
      setLoading(false);
    }
  }


  useEffect(() => {
    if (!user?.id) return;
    fetchemailConfig();
    fetchAvailableLocations();
  }, [user?.id, user?.companyId])


  console.log(frequencyData, "frequencyData");

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="flex items-center gap-3 mb-6">
          <Skeleton className="h-6 w-6 rounded-full" />
          <Skeleton className="h-5 w-32" />
        </div>

        {[...Array(4)].map((_, i) => (
          <Card key={i} className="bg-card/50 border-border/50">
            <CardHeader>
              <Skeleton className="h-4 w-40 mb-2" />
              <Skeleton className="h-3 w-64" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-10 w-full rounded-md" />
              <Skeleton className="h-8 w-1/2 rounded-md" />
            </CardContent>
          </Card>
        ))}

        <div className="flex justify-end gap-3 pt-4">
          <Skeleton className="h-10 w-32 rounded-md" />
          <Skeleton className="h-10 w-40 rounded-md" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
         {/* Frequency Selection */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Clock className="w-5 h-5 text-primary" />
            <CardTitle>Reminder Frequency</CardTitle>
          </div>
          <CardDescription>
            Set the priority level for calibration reminders
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            <Select
              value={config.frequency}
              onValueChange={(value: ReminderFrequency) =>
                setConfig((prev) => ({ ...prev, frequency: value }))
              }
            >
              <SelectTrigger className="h-12">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {frequencyOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    <div className="flex items-center gap-3">
                      <div className={`w-3 h-3 rounded-full ${option.color}`} />
                      <div>
                        <div className="font-medium">{option.label}</div>
                        <div className="text-xs text-muted-foreground">
                          {option.description}
                        </div>
                      </div>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex items-start gap-2 p-4 bg-muted/50 rounded-lg">
              <AlertCircle className="w-5 h-5 text-primary mt-0.5 flex-shrink-0" />
              <div className="text-sm">
                <p className="font-medium mb-1">Current Setting: {config.frequency.charAt(0).toUpperCase() + config.frequency.slice(1)}</p>
                <p className="text-muted-foreground">
                  {config.frequency === "normal" && "Reminders will be sent at standard intervals"}
                  {config.frequency === "important" && "Reminders will be sent more frequently with increased priority"}
                  {config.frequency === "critical" && "Reminders will be sent with maximum frequency and highest priority"}
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
      {/* Email Recipients by Role */}
      {(Object.keys(roleInfo) as ReminderRole[]).map((role) => (
        <Card key={role} className="animate-fade-in">
          <CardHeader>
            <div className="flex items-center gap-3">

              <div className={`p-3 rounded-lg ${roleInfo[role].color}`}>
                <span className="text-2xl">{roleInfo[role].icon}</span>
              </div>
              <div className=" w-full flex items-center justify-between">
                <div>
                  <CardTitle>{roleInfo[role].title}</CardTitle>
                  <CardDescription>{roleInfo[role].description}</CardDescription>
                </div>

                <Button variant="info" onClick={() => {
                  setisFrequencymodel(true)
                  setrecipient_role(roleInfo[role].title)
                }}>Set Frequency</Button>
              </div>




            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Add Email & Optional Location Input */}
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="flex-1">
                <Input
                  type="email"
                  placeholder="Enter email address (e.g. user@company.com)"
                  value={emailInputs[role]}
                  onChange={(e) =>
                    setEmailInputs((prev) => ({ ...prev, [role]: e.target.value }))
                  }
                  name={`email-${role}`}
                  autoComplete="new-email"
                  onKeyPress={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addEmail(role);
                    }
                  }}
                  className="h-10"
                />
              </div>

              {/* Location Selector (Optional) */}
              <div className="w-full sm:w-64">
                <Select
                  value={locationInputs[role]}
                  onValueChange={(val) =>
                    setLocationInputs((prev) => ({ ...prev, [role]: val }))
                  }
                >
                  <SelectTrigger className="h-10">
                    <SelectValue placeholder="Select Location" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">
                      <span className="flex items-center gap-1.5 font-medium">
                        <Globe className="w-3.5 h-3.5 text-blue-500" />
                        All Locations (Global)
                      </span>
                    </SelectItem>
                    {availableLocations.map((loc) => (
                      <SelectItem key={loc} value={loc}>
                        <span className="flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-amber-500" />
                          {loc}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button onClick={() => addEmail(role)} size="default" className="h-10 shrink-0" disabled={isSaving}>
                <Plus className="w-4 h-4 mr-1.5" />
                Add Recipient
              </Button>
            </div>

            {/* Email List with Location Badges */}
            {config.recipients[role].length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium">
                    Recipients ({config.recipients[role].length})
                  </Label>
                  <span className="text-[11px] text-muted-foreground hidden sm:inline">
                    Location-specific emails only receive reminders for instruments in their location
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {config.recipients[role].map((recipient, idx) => {
                    const norm = normalizeRecipient(recipient);
                    return (
                      <div
                        key={idx}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border bg-secondary/50 hover:bg-secondary/70 transition-colors shadow-2xs text-xs"
                      >
                        <Mail className="w-3.5 h-3.5 text-primary" />
                        <span className="font-semibold text-foreground">{norm.email}</span>
                        {norm.location ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                            <MapPin className="w-3 h-3 text-amber-500" />
                            {norm.location}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/20">
                            <Globe className="w-3 h-3 text-blue-500" />
                            All Locations (Global)
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => removeEmail(role, idx)}
                          className="ml-1 p-0.5 text-muted-foreground hover:text-destructive transition-colors rounded-sm cursor-pointer"
                          title="Remove recipient"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="text-center py-8 text-muted-foreground text-sm bg-muted/30 rounded-lg border-2 border-dashed">
                <Mail className="w-8 h-8 mx-auto mb-2 opacity-50" />
                No email addresses added yet
              </div>
            )}
          </CardContent>
        </Card>
      ))}

      {/* Dashboard & Inventory Display Configuration */}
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
              Instruments approaching their due date within this number of days will be highlighted in <span className="text-amber-600 dark:text-amber-400 font-bold">Yellow</span> in the Inventory List.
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
                    warningDays: Math.max(1, parseInt(e.target.value) || 7),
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
              {[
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
              ].map((item) => (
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

      {/* Save Button */}
      {/* <div className="flex justify-end gap-3 sticky bottom-4 bg-background/80 backdrop-blur-sm p-4 rounded-lg border">
        <Button variant="outline" onClick={() => window.location.reload()}>
          Reset
        </Button>
        <Button onClick={handleSave} >
          Save Configuration
        </Button>
      </div> */}


      <div className="flex justify-end gap-3 pt-4">
        <Button variant="outline" onClick={() => window.location.reload()}>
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


      {isFrequencymodel && (
        <FrequencyDialog open={isFrequencymodel} onClose={() => setisFrequencymodel(false)} data={frequencyData} setData={setfrequencyData} recipient_role={recipient_role} />
      )}

    </div>
  );
}
