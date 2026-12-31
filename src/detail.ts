const finest = 1.75,
  coarsest = 0.85,
  notch = 0.3;

// Trade canvas resolution for a steady frame rate. Sustained drops lower it.
// Recovery raises it again, less eagerly each time a raise turns out too costly.
export class Detail {
  private budget = finest;
  // The display's own frame interval, learned from its fastest recent frames.
  // A steady 30 Hz power-saving display isn't dropping frames.
  private pace = Infinity;
  private strain = 0;
  private patience = 96;
  private raised = false;

  ratio(density = devicePixelRatio) {
    return Math.min(density, this.budget);
  }

  // Take one frame time in ms. Returns whether the resolution changed.
  sample(elapsed: number, density = devicePixelRatio) {
    this.pace = Math.min(elapsed, this.pace * 1.002);
    const late = elapsed > 1.4 * Math.max(16, this.pace);
    this.strain = late ? Math.max(0, this.strain) + 1 : this.strain - 0.4;
    const before = this.ratio(density);
    if (this.strain > 12) {
      if (this.raised) this.patience *= 2;
      this.raised = false;
      this.budget = Math.max(coarsest, before - notch);
    } else if (this.strain < -this.patience) {
      this.raised = this.budget < finest;
      this.budget = Math.min(finest, this.budget + notch);
    } else return false;
    this.strain = 0;
    return before !== this.ratio(density);
  }
}
