import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Outlet, RouterProvider } from 'react-router'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { NavigationHistoryTracker, notifyNavigationStart } from '@/lib/navigation'
import { routes } from './routes'
import './fonts.css'

function NavigationRoot() {
    return (
        <>
            <NavigationHistoryTracker />
            <Outlet />
        </>
    )
}

const router = createBrowserRouter([{ element: <NavigationRoot />, children: routes }])
router.subscribe(() => notifyNavigationStart())

createRoot(document.getElementById('root')!).render(
    <SafeAreaProvider>
        <RouterProvider router={router} />
    </SafeAreaProvider>,
)
