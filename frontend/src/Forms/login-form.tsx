import { useState, useEffect } from "react"
import { useNavigate, useLocation, Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/lib/auth"
import { useToast } from "@/hooks/use-toast"
import { API_URL } from "@/lib/httpClient"
import axios from "axios"

export function LoginForm() {

    const { signInWithPassword } = useAuth()
    const { toast } = useToast()
    const navigate = useNavigate()
    const location = useLocation()
    const [email, setEmail] = useState("")
    const [password, setPassword] = useState("")
    const [loading, setLoading] = useState(false);

    const searchParams = new URLSearchParams(location.search);
    const redirectParam = searchParams.get("redirect");
    const stateFrom = (location.state as any)?.from?.pathname;
    let from = "/dashboard";
    if (redirectParam && redirectParam !== "/login" && redirectParam !== "/register" && redirectParam !== "/") {
        from = redirectParam;
    } else if (stateFrom && stateFrom !== "/login" && stateFrom !== "/register" && stateFrom !== "/") {
        from = stateFrom;
    }

    // Auth configuration from backend
    const [authConfig, setAuthConfig] = useState<{
        registrationEnabled: boolean;
    } | null>(null);

    useEffect(() => {
        const params = new URLSearchParams(location.search);
        if (params.get("session_expired") === "true") {
            toast({
                title: "Session Expired",
                description: "Your session has expired. Please sign in again to continue.",
                variant: "destructive",
            });
        }
    }, [location.search, toast]);

    useEffect(() => {
        axios.get(`${API_URL}/auth/config`)
            .then(res => setAuthConfig(res.data))
            .catch(() => {
                // Fallback: assume no registration
                setAuthConfig({ registrationEnabled: false });
            });
    }, []);

    const showRegistration = authConfig?.registrationEnabled;

    const handlePassword = async (e: React.FormEvent) => {
        e.preventDefault()
        setLoading(true);
        try {
            await signInWithPassword(email, password)
            toast({ title: "Signed in", description: "Welcome back!" })

            const storedUser = localStorage.getItem('auth_user')
            const parsedUser = storedUser ? JSON.parse(storedUser) : null

            if (parsedUser?.isSuperAdmin) {
                navigate("/super-admin/companies", { replace: true });
                return;
            }

            // Check if user needs onboarding after login
            const setupCompleted = localStorage.getItem('setupCompleted')
            const redirectTo = !setupCompleted ? "/onboarding" : from
            navigate(redirectTo, { replace: true })
        } catch (e: any) {
            toast({
                title: "Sign-in failed",
                description: e.message,
                variant: "destructive",
            })
        } finally {
            setLoading(false);
        }
    }

    return (
        <form className="flex flex-col gap-6" onSubmit={handlePassword} autoComplete="off">
            <div className="flex flex-col items-center gap-2 text-center">
                <h1 className="text-2xl font-bold">Login to your account</h1>
                <p className="text-muted-foreground text-sm">Enter your email below to login to your account</p>
            </div>
            <div className="grid gap-6">
                <div className="grid gap-3">
                    <Label htmlFor="email">Email</Label>
                    <Input
                        id="email"
                        type="email"
                        value={email}
                        placeholder="ivs@gaugemaster.com"
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                </div>
                <div className="grid gap-3">
                    <div className="flex items-center">
                        <Label htmlFor="password">Password</Label>
                        <a href="#" className="ml-auto text-sm underline-offset-4 hover:underline">
                            Forgot your password?
                        </a>
                    </div>
                    <Input
                        id="password"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </div>
                <Button type="submit" className="w-full" disabled={loading}>{loading ? "Logging in..." : "Login"}</Button>

            </div>

            {/* Registration link — only shown when backend allows public registration */}
            {showRegistration && (
                <div className="text-center text-sm">
                    Don&apos;t have an account?{" "}
                    <Link to="/register" className="underline underline-offset-4">
                        Sign up
                    </Link>
                </div>
            )}
        </form >
    )
}
