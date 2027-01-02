export type PickedImage = { uri: string; width: number; height: number; mimeType: string; fileSize: number }

function readDimensions(uri: string) {
    return new Promise<{ width: number; height: number }>((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
        image.onerror = () => reject(new Error('Could not read the selected image. Choose another photo.'))
        image.src = uri
    })
}

/** Opens the browser file picker for one image; resolves null when the user cancels. The caller revokes `uri`. */
export function pickImage(): Promise<PickedImage | null> {
    return new Promise((resolve, reject) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'image/*'
        input.addEventListener('cancel', () => resolve(null), { once: true })
        input.addEventListener('change', () => {
            const file = input.files?.[0]
            if (!file) { resolve(null); return }
            const uri = URL.createObjectURL(file)
            readDimensions(uri)
                .then(({ width, height }) => resolve({ uri, width, height, mimeType: file.type, fileSize: file.size }))
                .catch((error: unknown) => {
                    URL.revokeObjectURL(uri)
                    reject(error)
                })
        }, { once: true })
        input.click()
    })
}
