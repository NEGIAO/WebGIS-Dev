<template>
    <Teleport
        v-if="portalReady"
        :to="`#${portalId}`"
    >
        <TurnstileWidget ref="turnstileRef" />
    </Teleport>
</template>
<script lang="ts" src="./PresenceVerificationModal.ts"></script>
