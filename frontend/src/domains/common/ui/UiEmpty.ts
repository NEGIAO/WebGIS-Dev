/** Compact empty-state primitive; label and extra action content are supplied by consumers. */
import { defineComponent } from 'vue';
export default defineComponent({ name: 'UiEmpty', props: { label: { type: String, required: true }, compact: { type: Boolean, default: false } } });
