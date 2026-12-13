<template>
    <svg
        class="brand-icon"
        :class="`brand-icon--${name}`"
        :width="size"
        :height="size"
        :viewBox="viewBox"
        aria-hidden="true"
    >
        <template v-if="name === 'google'">
            <clipPath :id="clipId">
                <path
                    d="M12 10v4.5h6.47c-.5 2.7-3 4.74-6.47 4.74-3.9 0-7.1-3.3-7.1-7.25S8.1 4.75 12 4.75c1.8 0 3.35.6 4.6 1.8l3.4-3.4C18 1.2 15.24 0 12 0 5.4 0 0 5.4 0 12s5.4 12 12 12c7 0 11.5-4.9 11.5-11.7 0-.8-.1-1.54-.2-2.3z"
                />
            </clipPath>
            <filter :id="filterId">
                <feGaussianBlur stdDeviation="1" />
            </filter>
            <g :style="{ clipPath: `url(#${clipId})` }">
                <foreignObject
                    :style="{ filter: `url(#${filterId})` }"
                    height="28"
                    width="28"
                    transform="translate(-2 -2)"
                >
                    <div
                        xmlns="http://www.w3.org/1999/xhtml"
                        class="brand-icon__google-gradient"
                    />
                </foreignObject>
                <path
                    fill="#3186FF"
                    d="M11 8h16v8H11z"
                />
            </g>
        </template>
        <path
            v-else
            fill="currentColor"
            :d="monoPath"
        />
    </svg>
</template>

<script lang="ts" src="./BrandIcon.ts"></script>

<style scoped>
.brand-icon {
    display: inline-block;
    flex-shrink: 0;
    vertical-align: middle;
}

.brand-icon__google-gradient {
    width: 100%;
    height: 100%;
    background: conic-gradient(
        #ff4641,
        #fd5061 40deg,
        #fd5061 60deg,
        #3186ff 85deg,
        #3186ff 117deg,
        #00a5b7 142deg,
        #0ebc5f 167deg,
        #0ebc5f 200deg,
        #6cc500 226deg,
        #fc0 253deg,
        #ffd314 268deg,
        #fc0 292deg,
        #ff4641 327deg
    );
}
</style>
