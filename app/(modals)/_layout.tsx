import { Outlet } from 'react-router'

export { RouteErrorBoundary as ErrorBoundary } from '@/components/navigation/RouteErrorBoundary'

export default function ModalsLayout() {
    return <Outlet />
}
