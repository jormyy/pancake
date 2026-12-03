import { Redirect } from 'expo-router'

export default function DynastyRedirect() {
    return <Redirect href="/players?section=rankings" />
}
