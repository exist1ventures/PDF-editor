export interface LimitationItem {
  number: string;
  title: string;
  detail: string;
}

export const TEXT_EDIT_LIMITATIONS: readonly LimitationItem[] = [
  {
    number: '1',
    title: '글꼴이 달라 보일 수 있음',
    detail: '고친 부분은 앱에 내장된 Noto Sans KR(OFL) 글꼴로 쓰여 원래 문서의 글꼴과 다르게 보일 수 있습니다.',
  },
  {
    number: '2',
    title: '줄 단위 편집',
    detail: '클릭한 한 줄만 바뀌며 문단 전체가 자동으로 줄바꿈·재배치되지 않습니다. 길어지면 같은 칸에 맞춰 글자 크기를 줄이고, 그래도 넘치면 알려 드립니다.',
  },
  {
    number: '3',
    title: '스캔 PDF는 글자 고치기 불가',
    detail: '글자 정보가 없는 스캔(그림) PDF는 원래 글자를 고칠 수 없습니다. 대신 도구줄의 \'글자 추가\' 도구로 위에 써넣어 주세요.',
  },
  {
    number: '4',
    title: '윤곽선 글자 불가, 암호 PDF는 암호 필요',
    detail: '글자가 도형 윤곽선으로 바뀐 PDF는 고칠 수 없습니다. 암호가 걸린 PDF는 암호를 넣으면 편집할 수 있고, 저장한 새 파일에는 암호가 없습니다.',
  },
] as const;

export const SCANNED_PAGE_GUIDE =
  '이 페이지는 스캔(그림) 페이지라 원래 글자를 고칠 수 없습니다. 상단의 \'글자\' 도구로 새 글자를 추가해 덮어써 주세요.';
