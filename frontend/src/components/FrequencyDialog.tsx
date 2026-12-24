"use client";

import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectTrigger,
    SelectValue,
    SelectContent,
    SelectItem,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Trash2, Mail, Layers, CheckCircle2, Columns, ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import httpClient from "@/lib/httpClient";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";

export const MASTER_COLUMNS_OPTIONS = [
    { key: "sino", label: "# (S.No)" },
    { key: "name", label: "Device / Gauge Name" },
    { key: "id_code", label: "Gauge ID / Serial No" },
    { key: "location", label: "Location" },
    { key: "module", label: "Department / Module" },
    { key: "due_date", label: "Calibration Due Date" },
    { key: "last_calibration_date", label: "Last Cal. Date" },
    { key: "frequency", label: "Calibration Frequency" },
    { key: "make", label: "Make / Model" },
    { key: "range", label: "Range / Size" },
    { key: "least_count", label: "Least Count" },
    { key: "item_status", label: "Status" },
    { key: "calibration_source", label: "Cal. Source" },
];

export const DEFAULT_BULK_COLUMNS = ["sino", "name", "id_code", "location", "due_date"];

const REMINDER_FIELD_OPTIONS = [
    { value: "due_date", label: "Due Date" },
    { value: "calibration_date", label: "Calibration Date" },
    { value: "review_pending", label: "Review Pending" },
    { value: "approval_pending", label: "Approval Pending" },
] as const;

const isApprovalWorkflowField = (field?: string) =>
    field === "review_pending" || field === "approval_pending";

const DEFAULT_TEMPLATES: Record<string, string> = {
    default:
        "Hi\n\nThe device {{device_name}} with serial number {{serial_number}} is due for calibration on {{calibration_date}}. Please do the needful.",
    review_pending:
        "Hi,\nPlease find the list of calibration records pending review.",
    approval_pending:
        "Hi,\nPlease find the list of calibration records reviewed and pending approval.",
};

const applyReminderFieldChange = <T extends Record<string, any>>(item: T, nextField: string): T => {
    const next = { ...item, reminder_field: nextField };
    const nextIsWorkflow = isApprovalWorkflowField(nextField);
    const prevIsWorkflow = isApprovalWorkflowField(item.reminder_field);

    if (nextIsWorkflow && !prevIsWorkflow) {
        next.email_mode = "bulk";
    }

    const currentTrimmed = (item.mail_template || "").trim();
    const isBuiltInDefault =
        !currentTrimmed ||
        Object.values(DEFAULT_TEMPLATES).some((tpl) => tpl.trim() === currentTrimmed);
    if (isBuiltInDefault) {
        next.mail_template = nextIsWorkflow ? DEFAULT_TEMPLATES[nextField] : DEFAULT_TEMPLATES.default;
    }

    return next;
};

interface FrequencyDialogProps {
    open: boolean;
    onClose: () => void;
    data: any[];
    setData: (val: any[]) => void;
    recipient_role: string;
}

interface MailTimeItem {
    time: string;
}

interface FrequencyForm {
    no_of_mails: number;
    mail_times: MailTimeItem[];
    priority: string;
    when: string;
    reminder_start: number;
    reminder_start_unit: string;
    reminder_field: string;
    mail_template: string;
    /** 'single' = one email per instrument | 'bulk' = all instruments in one grouped email */
    email_mode: 'single' | 'bulk';
    bulk_columns?: string[];
}

export default function FrequencyDialog({
    open,
    onClose,
    data,
    setData,
    recipient_role,
}: FrequencyDialogProps) {
    const { user } = useAuth();
    const [isSaving, setIsSaving] = useState(false);
    const [isUpdateing, setisUpdateing] = useState(false);
    const [isDeleting, setisDeleting] = useState(false);

    const [isloading, setisloading] = useState(false);
    const [expandedExisting, setExpandedExisting] = useState<Record<string, boolean>>({});
    const [expandedNew, setExpandedNew] = useState<Record<number, boolean>>({ 0: true });

    const [forms, setForms] = useState<FrequencyForm[]>([
        {
            no_of_mails: 1,
            mail_times: [{ time: "" }],
            priority: "normal",
            when: "before",
            reminder_start: 15,
            reminder_start_unit: "Days",
            reminder_field: "due_date",
            email_mode: "single",
            bulk_columns: ["sino", "name", "id_code", "location", "due_date"],
            mail_template:
                "Hi\n\nThe device {{device_name}} with serial number {{serial_number}} is due for calibration on {{calibration_date}}. Please do the needful.",
        },
    ]);

    // ---------- helper: ensure mail_times is an array ----------
    const ensureMailTimes = (item: any) => {
        if (!item) return [];
        if (Array.isArray(item.mail_times)) return item.mail_times;
        if (typeof item.mail_times === "string") {
            try {
                const parsed = JSON.parse(item.mail_times);
                if (Array.isArray(parsed)) return parsed;
            } catch {
                // fallback: try simple string like "16:56"
                return [{ time: item.mail_times }];
            }
        }
        // fallback default
        return [{ time: "" }];
    };

    // ---------- fetch existing frequencies ----------
    const fetchfrequecny = async () => {
        setisloading(true)
        try {
            const params = {
                created_by: user.id,
                companyId: user.companyId,
                recipient_role,
            };
            const res = await httpClient.get("reminder/frequencyData", { params });
            const fetchedData = res.data.map((item: any) => ({
                ...item,
                mail_times: ensureMailTimes(item),
                priority: item.priority ?? "normal",
                bulk_columns: Array.isArray(item.bulk_columns) && item.bulk_columns.length > 0 ? item.bulk_columns : DEFAULT_BULK_COLUMNS,
            }));
            setData(fetchedData);
            // Auto-expand when there is only 1 frequency; keep multi-frequency lists cleanly collapsed
            if (fetchedData.length === 1 && fetchedData[0]?.id) {
                setExpandedExisting({ [fetchedData[0].id]: true });
            } else {
                setExpandedExisting({});
            }
            if (fetchedData.length > 0) {
                setForms([]);
                setExpandedNew({});
            }
        } catch (error) {
            console.log(error);
        } finally {
            setisloading(false)
        }
    };

    useEffect(() => {
        fetchfrequecny();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const toggleExistingExpand = (id: string) => {
        setExpandedExisting((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const toggleNewExpand = (idx: number) => {
        setExpandedNew((prev) => ({ ...prev, [idx]: prev[idx] === false }));
    };

    const setAllExistingExpanded = (expanded: boolean) => {
        const next: Record<string, boolean> = {};
        data.forEach((item) => {
            if (item?.id) next[item.id] = expanded;
        });
        setExpandedExisting(next);
    };

    const adjustMailCountOnList = <T extends Record<string, any>>(
        list: T[],
        idx: number,
        rawCount: number,
    ): T[] => {
        const count = Math.max(1, rawCount || 1);
        const updated = [...list];
        const existingTimes = Array.isArray(updated[idx].mail_times)
            ? [...updated[idx].mail_times]
            : [...ensureMailTimes(updated[idx])];
        while (existingTimes.length < count) {
            existingTimes.push({ time: "" });
        }
        updated[idx] = {
            ...updated[idx],
            no_of_mails: count,
            mail_times: existingTimes.slice(0, count),
        };
        return updated;
    };

    const updateMailTimeOnList = <T extends Record<string, any>>(
        list: T[],
        idx: number,
        mailIndex: number,
        value: string,
    ): T[] => {
        const updated = [...list];
        const nextTimes = Array.isArray(updated[idx].mail_times)
            ? [...updated[idx].mail_times]
            : [...ensureMailTimes(updated[idx])];
        nextTimes[mailIndex] = { ...(nextTimes[mailIndex] || {}), time: value };
        updated[idx] = { ...updated[idx], mail_times: nextTimes };
        return updated;
    };

    const toggleBulkColumnOnList = <T extends Record<string, any>>(
        list: T[],
        idx: number,
        colKey: string,
    ): T[] | null => {
        const updated = [...list];
        const currentCols: string[] =
            Array.isArray(updated[idx].bulk_columns) && updated[idx].bulk_columns.length > 0
                ? [...updated[idx].bulk_columns]
                : [...DEFAULT_BULK_COLUMNS];

        if (currentCols.includes(colKey)) {
            if (currentCols.length <= 1) {
                toast.error("At least one column must be selected");
                return null;
            }
            updated[idx] = { ...updated[idx], bulk_columns: currentCols.filter((c) => c !== colKey) };
        } else {
            updated[idx] = { ...updated[idx], bulk_columns: [...currentCols, colKey] };
        }
        return updated;
    };

    const setBulkPresetOnList = <T extends Record<string, any>>(
        list: T[],
        idx: number,
        preset: 'standard' | 'compact' | 'full',
    ): T[] => {
        const updated = [...list];
        const cols =
            preset === 'compact'
                ? ["sino", "name", "id_code", "due_date"]
                : preset === 'full'
                  ? ["sino", "name", "id_code", "location", "module", "due_date", "last_calibration_date", "frequency", "make", "range", "item_status"]
                  : ["sino", "name", "id_code", "location", "due_date"];
        updated[idx] = { ...updated[idx], bulk_columns: cols };
        return updated;
    };

    // ---------- new-template helpers ----------
    const addTemplate = () => {
        const nextIdx = forms.length;
        setForms([
            ...forms,
            {
                no_of_mails: 1,
                mail_times: [{ time: "" }],
                priority: "normal",
                when: "before",
                reminder_start: 15,
                reminder_start_unit: "Days",
                reminder_field: "due_date",
                email_mode: "single",
                bulk_columns: ["sino", "name", "id_code", "location", "due_date"],
                mail_template:
                    "Hi\n\nThe device {{device_name}} with serial number {{serial_number}} is due for calibration on {{calibration_date}}. Please do the needful.",
            },
        ]);
        setExpandedNew((prev) => ({ ...prev, [nextIdx]: true }));
    };

    // ---------- template delete (new form) ----------
    const deletetemplate = (index: number) => {
        setForms(forms.filter((_, idx) => idx !== index));
        setExpandedNew((prev) => {
            const remapped: Record<number, boolean> = {};
            Object.entries(prev).forEach(([k, val]) => {
                const n = Number(k);
                if (n < index) remapped[n] = val;
                else if (n > index) remapped[n - 1] = val;
            });
            return remapped;
        });
    };

    // ---------- delete frequency (existing) ----------
    const deleteFrequency = async (id: string) => {
        try {
            setisDeleting(true);
            await httpClient.delete("reminder/deleteReminder", { data: { id } });
            setData(data.filter((f) => f.id !== id));
            toast.success("Frequency deleted successfully!");
        } catch (error) {
            console.log(error);
            toast.error("Failed to delete frequency");
        } finally {
            setisDeleting(false);
        }
    };

    // ---------- submit new templates ----------
    const onSubmitAll = async () => {
        if (forms.length === 0) {
            toast.error("Please add at least one frequency template");
            return;
        }
        const hasMissingTime = forms.some(
            (f) => !Array.isArray(f.mail_times) || f.mail_times.length === 0 || f.mail_times.some((mt) => !mt?.time?.trim()),
        );
        if (hasMissingTime) {
            toast.error("Please select a valid time for all Mail Time slots");
            return;
        }
        try {
            setIsSaving(true);
            const newItems = forms.map((f) => ({
                id: Date.now() + Math.random(),
                ...f,
                created_by: user.id,
                companyId: user.companyId,
                recipient_role,
            }));
            await httpClient.post("reminder/saveReminder", { items: newItems });
            toast.success("Frequency created successfully!");
            onClose();
        } catch (error: any) {
            console.log(error);
            const msg = error?.response?.data?.message || "Failed to create frequencies";
            toast.error(Array.isArray(msg) ? msg.join(", ") : msg);
        } finally {
            setIsSaving(false);
        }
    };

    // ---------- update existing freq ----------
    const updateFrequency = async (item: any) => {
        const times = ensureMailTimes(item);
        if (times.length === 0 || times.some((mt: any) => !mt?.time?.trim())) {
            toast.error("Please select a valid time for all Mail Time slots");
            return;
        }
        try {
            setisUpdateing(true);
            const payload = {
                ...item,
                created_by: user.id,
                companyId: user.companyId,
                recipient_role,
            };
            await httpClient.put("reminder/updateReminder", payload);
            await fetchfrequecny();
            toast.success("Frequency updated successfully!");
        } catch (error: any) {
            console.error(error);
            const msg = error?.response?.data?.message || "Failed to update frequency";
            toast.error(Array.isArray(msg) ? msg.join(", ") : msg);
        } finally {
            setisUpdateing(false);
        }
    };

    const renderSummaryBadges = (item: any) => {
        const fieldOpt = REMINDER_FIELD_OPTIONS.find((f) => f.value === item.reminder_field);
        const fieldLabel = fieldOpt?.label || item.reminder_field || "Due Date";
        const isBulk = item.email_mode === "bulk";
        const priority = (item.priority || "normal").toLowerCase();
        const times = (Array.isArray(item.mail_times) ? item.mail_times : ensureMailTimes(item))
            .map((m: any) => m?.time)
            .filter(Boolean)
            .join(", ");

        const priorityStyle =
            priority === "high"
                ? "bg-red-100 text-red-700 border-red-200"
                : priority === "low"
                  ? "bg-slate-100 text-slate-600 border-slate-200"
                  : "bg-blue-100 text-blue-700 border-blue-200";

        return (
            <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                    {fieldLabel}
                </span>
                <span
                    className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                        isBulk
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-indigo-50 text-indigo-700 border-indigo-200"
                    }`}
                >
                    {isBulk ? "Bulk" : "Single"}
                </span>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-white text-slate-700 border border-slate-200">
                    {isApprovalWorkflowField(item.reminder_field)
                        ? `Daily${times ? ` · ${times}` : ""}`
                        : `${item.when || "before"} ${item.reminder_start ?? 0} ${item.reminder_start_unit || "Days"}${times ? ` · ${times}` : ""}`}
                </span>
                <span className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded-full border ${priorityStyle}`}>
                    {priority}
                </span>
            </div>
        );
    };

    const renderFrequencyFields = (
        item: any,
        handlers: {
            onMailCountChange: (count: number) => void;
            onUpdateKey: (key: string, value: any) => void;
            onReminderFieldChange: (nextField: string) => void;
            onMailTimeChange: (mailIdx: number, value: string) => void;
            onToggleBulkColumn: (colKey: string) => void;
            onSetBulkPreset: (preset: 'standard' | 'compact' | 'full') => void;
        },
    ) => {
        const mailTimes = Array.isArray(item.mail_times) ? item.mail_times : ensureMailTimes(item);
        const isWorkflow = isApprovalWorkflowField(item.reminder_field);
        const isBulk = item.email_mode === 'bulk';
        const isSingle = !isBulk;

        return (
            <div className="space-y-4">
                {/* Section 1: Schedule, Field & Priority */}
                <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-6 gap-3.5">
                        <div>
                            <label className="text-xs font-semibold text-slate-700 mb-1 block">No. of Mails</label>
                            <Input
                                type="number"
                                min={1}
                                value={item.no_of_mails}
                                onChange={(e) => handlers.onMailCountChange(parseInt(e.target.value) || 1)}
                            />
                        </div>

                        {!isWorkflow ? (
                            <>
                                <div>
                                    <label className="text-xs font-semibold text-slate-700 mb-1 block">Email When</label>
                                    <Select value={item.when} onValueChange={(v) => handlers.onUpdateKey("when", v)}>
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="before">Before</SelectItem>
                                            <SelectItem value="after">After</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div>
                                    <label className="text-xs font-semibold text-slate-700 mb-1 block">Reminder Start</label>
                                    <Input
                                        type="number"
                                        value={item.reminder_start}
                                        onChange={(e) => handlers.onUpdateKey("reminder_start", parseInt(e.target.value) || 0)}
                                    />
                                </div>

                                <div>
                                    <label className="text-xs font-semibold text-slate-700 mb-1 block">Unit</label>
                                    <Select value={item.reminder_start_unit} onValueChange={(v) => handlers.onUpdateKey("reminder_start_unit", v)}>
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="Days">Days</SelectItem>
                                            <SelectItem value="Week">Week</SelectItem>
                                            <SelectItem value="Month">Month</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                            </>
                        ) : (
                            <div className="sm:col-span-2 md:col-span-3 flex items-end">
                                <div className="w-full rounded-md border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs text-blue-800">
                                    Runs daily at Mail Time(s) when pending calibrations exist.
                                </div>
                            </div>
                        )}

                        <div>
                            <label className="text-xs font-semibold text-slate-700 mb-1 block">Reminder Field</label>
                            <Select value={item.reminder_field} onValueChange={handlers.onReminderFieldChange}>
                                <SelectTrigger>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {REMINDER_FIELD_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div>
                            <label className="text-xs font-semibold text-slate-700 mb-1 block">Priority</label>
                            <Select value={item.priority} onValueChange={(v) => handlers.onUpdateKey("priority", v)}>
                                <SelectTrigger>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="normal">Normal</SelectItem>
                                    <SelectItem value="high">High</SelectItem>
                                    <SelectItem value="low">Low</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                </div>

                {/* Section 2: Email Mode & Bulk Columns */}
                <div className="p-3.5 rounded-lg border border-slate-200 bg-white">
                    <label className="text-xs font-semibold text-slate-700 mb-2 block">Email Mode</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                            type="button"
                            onClick={() => handlers.onUpdateKey("email_mode", "single")}
                            className={`relative flex items-start gap-3 p-3 rounded-xl border-2 text-left transition-all duration-200 cursor-pointer ${
                                isSingle
                                    ? 'border-indigo-500 bg-indigo-50 shadow-sm'
                                    : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'
                            }`}
                        >
                            <span className={`mt-0.5 p-1.5 rounded-lg ${
                                isSingle ? 'bg-indigo-100 text-indigo-600' : 'bg-gray-100 text-gray-400'
                            }`}>
                                <Mail className="h-4 w-4" />
                            </span>
                            <span className="flex-1 min-w-0">
                                <span className={`block text-xs font-semibold ${
                                    isSingle ? 'text-indigo-700' : 'text-gray-700'
                                }`}>Single</span>
                                <span className="block text-[11px] text-gray-500 mt-0.5 leading-tight">
                                    {isWorkflow ? 'One email per calibration record' : 'One email per instrument'}
                                </span>
                            </span>
                            {isSingle && (
                                <CheckCircle2 className="h-4 w-4 text-indigo-500 absolute top-2 right-2 flex-shrink-0" />
                            )}
                        </button>

                        <button
                            type="button"
                            onClick={() => handlers.onUpdateKey("email_mode", "bulk")}
                            className={`relative flex items-start gap-3 p-3 rounded-xl border-2 text-left transition-all duration-200 cursor-pointer ${
                                isBulk
                                    ? 'border-emerald-500 bg-emerald-50 shadow-sm'
                                    : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'
                            }`}
                        >
                            <span className={`mt-0.5 p-1.5 rounded-lg ${
                                isBulk ? 'bg-emerald-100 text-emerald-600' : 'bg-gray-100 text-gray-400'
                            }`}>
                                <Layers className="h-4 w-4" />
                            </span>
                            <span className="flex-1 min-w-0">
                                <span className={`block text-xs font-semibold ${
                                    isBulk ? 'text-emerald-700' : 'text-gray-700'
                                }`}>Bulk</span>
                                <span className="block text-[11px] text-gray-500 mt-0.5 leading-tight">
                                    {isWorkflow ? 'All pending records in one email' : 'All instruments in one email'}
                                </span>
                            </span>
                            {isBulk && (
                                <CheckCircle2 className="h-4 w-4 text-emerald-500 absolute top-2 right-2 flex-shrink-0" />
                            )}
                        </button>
                    </div>

                    {isBulk && isWorkflow && (
                        <div className="mt-3 p-3 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/40 rounded-xl text-xs text-emerald-900 dark:text-emerald-200">
                            Included table columns: <b>Certificate No, Instrument, ID Code / Serial No, Calibrated By, Cal. Date{item.reminder_field === 'approval_pending' ? ', Reviewed By' : ''}, Verdict, Approval Status</b>.
                        </div>
                    )}
                    {isBulk && !isWorkflow && (
                        <div className="mt-3 p-3.5 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/40 rounded-xl space-y-2.5 animate-in fade-in">
                            <div className="flex items-center justify-between flex-wrap gap-2">
                                <div className="flex items-center gap-2">
                                    <Columns className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                    <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                                        Bulk Email Table Columns ({((item.bulk_columns || DEFAULT_BULK_COLUMNS) as string[]).length} selected)
                                    </span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    {(['compact', 'standard', 'full'] as const).map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            onClick={() => handlers.onSetBulkPreset(preset)}
                                            className="text-[10px] font-semibold px-2 py-0.5 rounded bg-white dark:bg-emerald-900 border border-emerald-300 text-emerald-700 dark:text-emerald-200 hover:bg-emerald-100 cursor-pointer capitalize"
                                        >
                                            {preset === 'full' ? 'Full Details' : preset}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="flex flex-wrap gap-1.5 pt-1">
                                {MASTER_COLUMNS_OPTIONS.map((col) => {
                                    const isSelected = (item.bulk_columns || DEFAULT_BULK_COLUMNS).includes(col.key);
                                    return (
                                        <button
                                            key={col.key}
                                            type="button"
                                            onClick={() => handlers.onToggleBulkColumn(col.key)}
                                            className={`text-xs px-2.5 py-1 rounded-lg border transition-all flex items-center gap-1.5 cursor-pointer font-medium ${
                                                isSelected
                                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs font-semibold'
                                                    : 'bg-white dark:bg-card text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-emerald-300'
                                            }`}
                                        >
                                            {isSelected && <CheckCircle2 className="w-3 h-3 text-white" />}
                                            {col.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>

                {/* Section 3: Mail Times */}
                <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2">
                    <label className="text-xs font-semibold text-slate-700 block">Mail Times</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                        {mailTimes.map((m: any, mIdx: number) => (
                            <div key={mIdx} className="p-2.5 bg-white border border-slate-200 rounded-md">
                                <label className="text-[11px] font-medium text-slate-500 block mb-1">Mail {mIdx + 1} Time</label>
                                <Input
                                    type="time"
                                    value={m?.time || ""}
                                    onChange={(e) => handlers.onMailTimeChange(mIdx, e.target.value)}
                                    onClick={(e) => {
                                        try {
                                            if ("showPicker" in HTMLInputElement.prototype) {
                                                (e.target as HTMLInputElement).showPicker();
                                            }
                                        } catch { }
                                    }}
                                />
                            </div>
                        ))}
                    </div>
                </div>

                {/* Section 4: Mail Template */}
                <div className="p-3.5 rounded-lg border border-amber-200 bg-amber-50/60">
                    <h3 className="font-semibold text-xs text-amber-900 mb-2">Mail Template</h3>
                    <Textarea
                        rows={4}
                        className="bg-white"
                        value={item.mail_template}
                        onChange={(e) => handlers.onUpdateKey("mail_template", e.target.value)}
                    />
                </div>
            </div>
        );
    };

    return (
        <Dialog open={open} onOpenChange={onClose} >
            <DialogContent className={`max-w-6xl w-[95vw] h-[88vh] max-h-[88vh] !flex !flex-col p-0 gap-0 overflow-hidden ${isSaving ? "opacity-95" : "opacity-100"}`}>
                {/* FIXED HEADER */}
                <DialogHeader className="px-6 py-4 pr-12 border-b border-slate-200 bg-white shrink-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <DialogTitle className="text-xl font-semibold text-slate-900">Reminder Frequency Settings</DialogTitle>
                        <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                            {recipient_role}
                        </span>
                    </div>
                </DialogHeader>

                {/* SCROLLABLE BODY */}
                <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 bg-slate-50/70 space-y-6">
                    {isloading ? (
                        /* LOADING SKELETON - Existing Templates */
                        <div className="animate-pulse space-y-4">
                            <div className="h-5 bg-gray-300 rounded w-48" />

                            {[1, 2].map((i) => (
                                <Card key={i} className="p-4 border-2 border-slate-200 rounded-xl bg-white space-y-4">
                                    <div className="h-4 bg-gray-300 rounded w-40" />

                                    <div className="grid grid-cols-6 gap-4">
                                        {Array.from({ length: 6 }).map((_, idx) => (
                                            <div key={idx} className="space-y-2">
                                                <div className="h-3 bg-gray-300 rounded w-24" />
                                                <div className="h-10 bg-gray-200 rounded" />
                                            </div>
                                        ))}
                                    </div>

                                    <div className="space-y-2">
                                        <div className="h-3 bg-gray-300 rounded w-32" />
                                        {Array.from({ length: 2 }).map((_, idx) => (
                                            <div key={idx} className="h-10 bg-gray-200 rounded" />
                                        ))}
                                    </div>

                                    <div className="h-24 bg-gray-200 rounded" />
                                </Card>
                            ))}
                        </div>
                    ) : (
                        <>
                            {/* ========== EXISTING (editable) ========== */}
                            <section className="space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <h3 className="font-semibold text-base text-slate-900">Existing Frequencies (Editable)</h3>
                                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                                            {data.length}
                                        </span>
                                    </div>
                                    {data.length > 0 && (
                                        <div className="flex items-center gap-2">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="h-7 text-xs bg-white"
                                                onClick={() => setAllExistingExpanded(true)}
                                            >
                                                Expand All
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="h-7 text-xs bg-white"
                                                onClick={() => setAllExistingExpanded(false)}
                                            >
                                                Collapse All
                                            </Button>
                                        </div>
                                    )}
                                </div>

                                {data.length === 0 ? (
                                    <div className="p-4 rounded-xl border border-dashed border-slate-300 bg-white text-sm text-muted-foreground">
                                        No frequency added yet.
                                    </div>
                                ) : (
                                    <div className="space-y-3.5">
                                        {data.map((item, idx) => {
                                            const isExpanded = !!expandedExisting[item.id];
                                            return (
                                                <Card
                                                    key={item.id}
                                                    className="rounded-xl border-2 border-slate-200 bg-white shadow-sm overflow-hidden"
                                                >
                                                    {/* Accordion Header */}
                                                    <button
                                                        type="button"
                                                        onClick={() => toggleExistingExpand(item.id)}
                                                        className="w-full px-4 py-3 bg-slate-50/90 hover:bg-slate-100/90 transition-colors flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer"
                                                    >
                                                        <div className="flex flex-wrap items-center gap-2.5">
                                                            {isExpanded ? (
                                                                <ChevronDown className="h-4 w-4 text-slate-600 shrink-0" />
                                                            ) : (
                                                                <ChevronRight className="h-4 w-4 text-slate-500 shrink-0" />
                                                            )}
                                                            <span className="font-semibold text-sm text-slate-900">
                                                                Existing Template #{idx + 1}
                                                            </span>
                                                            {renderSummaryBadges(item)}
                                                        </div>
                                                        <span className="text-xs font-medium text-slate-500">
                                                            {isExpanded ? "Collapse" : "Expand"}
                                                        </span>
                                                    </button>

                                                    {/* Expanded Content */}
                                                    {isExpanded && (
                                                        <div className="p-4 border-t border-slate-200 bg-white space-y-4">
                                                            {renderFrequencyFields(item, {
                                                                onMailCountChange: (count) => setData(adjustMailCountOnList(data, idx, count)),
                                                                onUpdateKey: (key, value) => {
                                                                    const updated = [...data];
                                                                    updated[idx] = { ...updated[idx], [key]: value };
                                                                    setData(updated);
                                                                },
                                                                onReminderFieldChange: (nextField) => {
                                                                    const updated = [...data];
                                                                    updated[idx] = applyReminderFieldChange(updated[idx], nextField);
                                                                    setData(updated);
                                                                },
                                                                onMailTimeChange: (mIdx, value) =>
                                                                    setData(updateMailTimeOnList(data, idx, mIdx, value)),
                                                                onToggleBulkColumn: (colKey) => {
                                                                    const next = toggleBulkColumnOnList(data, idx, colKey);
                                                                    if (next) setData(next);
                                                                },
                                                                onSetBulkPreset: (preset) => setData(setBulkPresetOnList(data, idx, preset)),
                                                            })}

                                                            {/* DELETE & UPDATE */}
                                                            <div className="pt-2 border-t border-slate-100 flex justify-end gap-2.5">
                                                                <Button variant="destructive" onClick={() => deleteFrequency(item.id)} disabled={isDeleting}>
                                                                    {isDeleting ? "Deleting..." : "Delete"}
                                                                </Button>
                                                                <Button variant="success" onClick={() => updateFrequency(item)} disabled={isUpdateing}>
                                                                    {isUpdateing ? "Updating..." : "Update"}
                                                                </Button>
                                                            </div>
                                                        </div>
                                                    )}
                                                </Card>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>

                            {/* ========== NEW TEMPLATES ========== */}
                            {forms.length > 0 && (
                                <section className="space-y-3 pt-2 border-t border-slate-200">
                                    <div className="flex items-center gap-2">
                                        <h3 className="font-semibold text-base text-slate-900">New Templates</h3>
                                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                                            {forms.length}
                                        </span>
                                    </div>

                                    <div className="space-y-3.5">
                                        {forms.map((form, idx) => {
                                            const isExpanded = expandedNew[idx] !== false;
                                            return (
                                                <Card
                                                    key={idx}
                                                    className="rounded-xl border-2 border-indigo-200 bg-white shadow-sm overflow-hidden"
                                                >
                                                    <div
                                                        onClick={() => toggleNewExpand(idx)}
                                                        className="w-full px-4 py-3 bg-indigo-50/70 hover:bg-indigo-100/70 transition-colors flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none"
                                                    >
                                                        <div className="flex flex-wrap items-center gap-2.5">
                                                            {isExpanded ? (
                                                                <ChevronDown className="h-4 w-4 text-indigo-600 shrink-0" />
                                                            ) : (
                                                                <ChevronRight className="h-4 w-4 text-indigo-500 shrink-0" />
                                                            )}
                                                            <span className="font-semibold text-sm text-indigo-950">
                                                                New Template #{idx + 1}
                                                            </span>
                                                            {renderSummaryBadges(form)}
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-xs font-medium text-indigo-600">
                                                                {isExpanded ? "Collapse" : "Expand"}
                                                            </span>
                                                            <Button
                                                                type="button"
                                                                variant="destructive"
                                                                size="icon"
                                                                className="h-7 w-7"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    deletetemplate(idx);
                                                                }}
                                                            >
                                                                <Trash2 className="h-3.5 w-3.5" />
                                                            </Button>
                                                        </div>
                                                    </div>

                                                    {isExpanded && (
                                                        <div className="p-4 border-t border-indigo-100 bg-white">
                                                            {renderFrequencyFields(form, {
                                                                onMailCountChange: (count) => setForms(adjustMailCountOnList(forms, idx, count)),
                                                                onUpdateKey: (key, value) => {
                                                                    const updated = [...forms];
                                                                    updated[idx] = { ...updated[idx], [key]: value };
                                                                    setForms(updated);
                                                                },
                                                                onReminderFieldChange: (nextField) => {
                                                                    const updated = [...forms];
                                                                    updated[idx] = applyReminderFieldChange(updated[idx], nextField);
                                                                    setForms(updated);
                                                                },
                                                                onMailTimeChange: (mIdx, value) =>
                                                                    setForms(updateMailTimeOnList(forms, idx, mIdx, value)),
                                                                onToggleBulkColumn: (colKey) => {
                                                                    const next = toggleBulkColumnOnList(forms, idx, colKey);
                                                                    if (next) setForms(next);
                                                                },
                                                                onSetBulkPreset: (preset) => setForms(setBulkPresetOnList(forms, idx, preset)),
                                                            })}
                                                        </div>
                                                    )}
                                                </Card>
                                            );
                                        })}
                                    </div>
                                </section>
                            )}
                        </>
                    )}
                </div>

                {/* FIXED FOOTER */}
                <DialogFooter className="px-6 py-3.5 border-t border-slate-200 bg-white shrink-0 flex flex-row items-center justify-between sm:justify-between gap-3">
                    <div className="text-xs text-slate-500">
                        {data.length} existing {data.length === 1 ? "frequency" : "frequencies"}
                        {forms.length > 0 ? ` · ${forms.length} unsaved draft${forms.length === 1 ? "" : "s"}` : ""}
                    </div>
                    <div className="flex items-center gap-2.5">
                        <Button onClick={onSubmitAll} variant="hero" disabled={isSaving || isloading || forms.length === 0}>
                            {isSaving ? "Saving..." : "Add All Frequencies"}
                        </Button>

                        <Button type="button" variant="secondary" onClick={addTemplate} disabled={isSaving || isloading}>
                            + Add Another
                        </Button>
                    </div>
                </DialogFooter>

            </DialogContent>
        </Dialog>
    );
}
