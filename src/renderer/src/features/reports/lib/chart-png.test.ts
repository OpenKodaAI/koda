import { drawPicture, PICTURE } from './chart-png';

describe('the picture of the chart (L21 §9)', () => {
  it('draws the values of the report and nothing for an unknown one', () => {
    const rects: [string, number, number][] = [];
    const words: string[] = [];
    const pen = {
      fillStyle: '',
      font: '',
      textAlign: 'left' as CanvasTextAlign,
      fillRect(_x: number, _y: number, width: number, height: number) {
        rects.push([this.fillStyle, width, height]);
      },
      fillText: (value: string) => void words.push(value),
    };
    drawPicture(
      pen,
      {
        title: 'Usage',
        labels: ['Mon', 'Tue', 'Wed'],
        series: [{ name: 'Billed', values: [4, null, 2], color: 'red' }],
        format: (value) => `$${value}`,
      },
      { paper: 'white', ink: 'black', quiet: 'grey' },
    );
    expect(rects[0]).toEqual(['white', PICTURE.width, PICTURE.height]);
    const columns = rects.filter(([color, width]) => color === 'red' && width > 10);
    expect(columns.map(([, , height]) => height)).toEqual([460, 0, 230]);
    expect(words).toEqual(expect.arrayContaining(['Usage', 'Billed', 'Mon', 'Tue', '$0', '$4']));
  });
});
